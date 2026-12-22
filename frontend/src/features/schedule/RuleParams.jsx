import { useState } from "react";
import { Check } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../components/ui/select";
import { StatusPicker } from "./ExistingCourses.jsx";
import { describeTime, periods, weekdays } from "./time.js";

const days = weekdays.map((_, i) => i + 1);

function TimePicker({ params, catalogs, onChange }) {
  const { cells, weeks } = params;
  const [custom, setCustom] = useState(!catalogs.weeks.some((option) => option.value === weeks));
  const chosen = new Set(cells.map(([d, p]) => d + ":" + p));
  const active = (day, period) => chosen.has(day + ":" + period);

  function toggle(selectedDays, hours) {
    const next = cells.filter(([d, p]) => !selectedDays.includes(d) || !hours.includes(p));
    if (cells.length - next.length !== selectedDays.length * hours.length) {
      for (const day of selectedDays) {
        for (const period of hours) next.push([day, period]);
      }
    }
    onChange({ cells: next });
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={custom ? "custom" : weeks} onValueChange={(value) => {
          setCustom(value === "custom");
          onChange({ weeks: value === "custom" ? "" : value });
        }}>
          <SelectTrigger aria-label="周次" size="sm" className="w-auto min-w-24">
            <SelectValue>{(value) => catalogs.weeks.find((w) => w.value === value)?.label || "指定周次"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {catalogs.weeks.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            <SelectItem value="custom">指定周次</SelectItem>
          </SelectPopup>
        </Select>
        {custom && <Input aria-label="指定周次" required size="sm" className="min-w-24 flex-1" placeholder="如 1-6,9,11"
          value={weeks} onChange={(event) => onChange({ weeks: event.target.value.replaceAll("，", ",") })} />}
        <Button size="xs" variant="ghost" className="ms-auto" disabled={!cells.length} onClick={() => onChange({ cells: [] })}>清空</Button>
      </div>
      <div className="time-picker">
        <div className="time-row">
          <span className="text-center text-muted-foreground">节</span>
          {weekdays.map((label, index) => (
            <Button key={label} variant="ghost" size="xs" aria-label={label + "全天"}
              aria-pressed={periods.every((p) => active(index + 1, p))}
              onClick={() => toggle([index + 1], periods)}>{label}</Button>
          ))}
        </div>
        {periods.map((period) => (
          <div key={period} className="time-row">
            <Button variant="ghost" size="xs" aria-label={`每天第${period}节`}
              aria-pressed={days.every((d) => active(d, period))} onClick={() => toggle(days, [period])}>{period}</Button>
            {days.map((day) => (
              <Button className="time-cell" variant="ghost" size="xs" key={day}
                aria-label={`${weekdays[day - 1]}第${period}节`} aria-pressed={active(day, period)}
                onClick={() => toggle([day], [period])}>
                {active(day, period) && <Check />}
              </Button>
            ))}
          </div>
        ))}
      </div>
      <div className="line-clamp-2 text-xs text-muted-foreground" aria-live="polite">
        {cells.length ? describeTime(params, catalogs.weeks) : "点击格子选时段，点击星期或节次可整列、整行选择"}
      </div>
    </div>
  );
}

export function RuleParams({ spec, catalogs, params, onChange }) {
  return spec.params.map((field) => {
    const { kind, key, placeholder } = field;
    const mode = spec.kind === "hard" ? field.hardLabel : field.softLabel;
    const label = mode ? mode + field.label : field.label;
    if (kind === "statuses") {
      return <StatusPicker key={key} mode={spec.type} value={params.statuses} onChange={(statuses) => onChange({ statuses })} />;
    }
    const value = params[key];
    if (kind === "timeGrid") {
      return <TimePicker key={key} catalogs={catalogs} params={params} onChange={onChange} />;
    }
    if (kind === "weekdays") {
      return (
        <div key={key} className="grid gap-2 text-sm">
          <span>{label}</span>
          <div className="flex flex-wrap gap-1">
            {days.map((day) => {
              const checked = value.includes(day);
              return (
                <Button key={day} variant={checked ? "default" : "outline"} aria-pressed={checked} size="sm"
                  onClick={() => onChange({ [key]: checked ? value.filter((item) => item !== day) : [...value, day] })}>
                  {weekdays[day - 1]}
                </Button>
              );
            })}
          </div>
        </div>
      );
    }
    const numeric = kind === "number";
    return (
      <label key={key} className="grid gap-2 text-sm">
        {label}
        <Input type={numeric ? "number" : "text"} min={numeric ? 0 : undefined} step={key === "minimum" ? 1 : numeric ? 0.01 : undefined}
          placeholder={spec.type === "capacity_min" ? "请输入最低余量" : placeholder || "多个值用逗号分隔"} value={Array.isArray(value) ? value.join("，") : value ?? ""}
          onChange={(event) => onChange({ [key]: event.target.value })} />
      </label>
    );
  });
}
