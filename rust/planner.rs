//! Bounded course-combination search for the local WebView.
//! No allocator, imports, browser access or student data. See plannerKernel.js for the wire format.
#![no_std]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_: &PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const MAX_BUNDLES: usize = 200;
const MAX_GROUPS: usize = 4096;
const MAX_KEYS: usize = 32768;
const WORDS: usize = 262144;
const HEADER: usize = 8;
const APPROXIMATE: u32 = 1 << 16;

static mut BUFFER: [u32; WORDS] = [0; WORDS];

#[no_mangle]
pub extern "C" fn buffer_ptr() -> *mut u32 {
    core::ptr::addr_of_mut!(BUFFER).cast()
}

#[no_mangle]
pub extern "C" fn buffer_words() -> usize {
    WORDS
}

#[derive(Clone, Copy)]
struct Group {
    sum: u32,
    min: u32,
}

const EMPTY_GROUP: Group = Group {
    sum: 0,
    min: u32::MAX,
};

// Lexicographic: count, covered credit units, priority, preferred teacher count, seats.
type Score = [i64; 5];

struct Search<'a> {
    data: &'a [u32],
    bundle_count: usize,
    max_count: usize,
    used: [bool; MAX_KEYS],
    groups: [Group; MAX_GROUPS],
    picked: [u32; MAX_BUNDLES],
    winner: [u32; MAX_BUNDLES],
    improved: usize,
    best: Score,
    work: i32,
}

impl Search<'_> {
    fn visit(&mut self, index: usize, remaining: u32, score: Score) {
        self.work -= 1;
        if self.work < 0 {
            return;
        }
        let count = score[0] as usize;
        if score > self.best {
            self.best = score;
            self.improved = count;
            self.winner[..count].copy_from_slice(&self.picked[..count]);
        }
        if count >= self.max_count
            || index >= self.bundle_count
            || count + self.bundle_count - index < self.best[0] as usize
        {
            return;
        }

        let data = self.data;
        let start = data[HEADER + index] as usize;
        let end = data[HEADER + index + 1] as usize;
        if remaining < data[start] {
            return;
        }
        let mut at = start + 1;
        while at < end {
            self.work -= 1;
            if self.work < 0 {
                return;
            }
            let row = &data[at..at + 8];
            let cost = row[1];
            let group = row[2] as usize;
            let limit = row[3];
            let keys_at = at + 8;
            at = keys_at + row[7] as usize;
            let keys = &data[keys_at..at];
            if cost > remaining || keys.iter().any(|&k| self.used[k as usize]) {
                continue;
            }

            let prev = self.groups[group];
            let mut gain = 0;
            if limit != 0 {
                let sum = prev.sum + cost; // total selected cost never exceeds budget
                let min = prev.min.min(cost);
                if cost == 0 || sum - min >= limit {
                    continue;
                }
                gain = sum.min(limit) - prev.sum;
                self.groups[group] = Group { sum, min };
            }
            for &key in keys {
                self.used[key as usize] = true;
            }
            self.picked[count] = row[0];
            let next = [
                score[0] + 1,
                score[1] + i64::from(gain),
                score[2] + i64::from(row[4] as i32),
                score[3] + i64::from(row[5]),
                score[4] + i64::from(row[6]),
            ];
            self.visit(index + 1, remaining - cost, next);
            self.groups[group] = prev;
            for &key in keys {
                self.used[key as usize] = false;
            }
            if self.work < 0 {
                return;
            }
        }
        self.visit(index + 1, remaining, score);
    }
}

// Status low bits = length of a strictly better selection (0 keeps the JS seed).
// Bit 16 records budget exhaustion. Invalid lengths request the JS fallback.
#[no_mangle]
pub extern "C" fn search(words: usize) -> u32 {
    if !(HEADER + 2..=WORDS).contains(&words) {
        return u32::MAX;
    }
    // SAFETY: This wasm32 module is single-threaded and has no imports. No host
    // code executes while search owns the range reserved in the linear memory.
    let data = unsafe { core::slice::from_raw_parts_mut(buffer_ptr(), words) };
    let bundle_count = data[0] as usize;
    if !(1..=MAX_BUNDLES).contains(&bundle_count) || words < HEADER + bundle_count + 1 {
        return u32::MAX;
    }
    let mut search = Search {
        data,
        bundle_count,
        max_count: data[1] as usize,
        used: [false; MAX_KEYS],
        groups: [EMPTY_GROUP; MAX_GROUPS],
        picked: [0; MAX_BUNDLES],
        winner: [0; MAX_BUNDLES],
        improved: 0,
        best: [
            i64::from(data[3]),
            i64::from(data[4]),
            i64::from(data[5] as i32),
            i64::from(data[6]),
            i64::from(data[7]),
        ],
        work: 80_000,
    };
    search.visit(0, data[2], [0; 5]);
    let count = search.improved;
    let status = if search.work < 0 { APPROXIMATE } else { 0 };
    let winner = search.winner;
    data[..count].copy_from_slice(&winner[..count]);
    status | count as u32
}
