import { useState } from "react";
import { useSnapshot } from "valtio";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, ArrowRightLeft, ChevronRight, Copy, Ellipsis, GripVertical, Plus, ShieldCheck, SlidersHorizontal, Trash2 } from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Switch } from "../../components/ui/switch";
import { entryStatus } from "./ExistingCourses.jsx";
import { RuleParams } from "./RuleParams.jsx";
import { ruleSummary, validationError } from "./rules.js";

function RuleEditor({ initial, spec, catalogs, onSave, onClose, busy }) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  function submit(event) {
    event.preventDefault();
    const message = validationError(draft, spec, catalogs);
    if (message) return setError(message);
    onSave(draft).then(onClose).catch((reason) => setError(reason.message));
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogPopup className="rule-editor" data-kind={spec.kind} closeProps={{ "aria-label": "关闭" }}>
        <DialogHeader>
          <DialogTitle className="text-base">{spec.label} · {spec.kind === "soft" ? "软规则" : "硬规则"}</DialogTitle>
          {spec.hint && <DialogDescription className="text-xs">{spec.hint}</DialogDescription>}
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-col">
          <DialogPanel plain className="grid gap-4 overflow-y-auto py-4">
            <RuleParams spec={spec} catalogs={catalogs} params={draft.params} onChange={(patch) => {
              setDraft((prev) => ({ ...prev, params: { ...prev.params, ...patch } }));
              setError("");
            }} />
            {error && <p role="alert" className="text-xs text-destructive-foreground">{error}</p>}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={busy} />}>取消</DialogClose>
            <Button type="submit" loading={busy}>{draft.id ? "保存" : "添加规则"}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function RuleActions({ rule, spec, rows, busy, onChange, onEdit, onMove }) {
  const soft = spec.kind === "soft";
  const index = rows.findIndex((row) => row.id === rule.id);
  function convert() {
    const next = { ...rule, type: spec.counterpart };
    if (next.type === "capacity_min" && next.params.minimum == null) onEdit(next);
    else onChange(next);
  }
  return (
    <Menu>
      <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="text-muted-foreground" disabled={busy}
        aria-label={spec.label + "的操作"} />}><Ellipsis /></MenuTrigger>
      <MenuPopup align="end">
        {soft && <>
          <MenuItem disabled={index <= 0} onClick={() => onMove(rule.id, rows[index - 1]?.id)}><ArrowUp />上移一位</MenuItem>
          <MenuItem disabled={index >= rows.length - 1} onClick={() => onMove(rule.id, rows[index + 1]?.id)}><ArrowDown />下移一位</MenuItem>
          <MenuSeparator />
          <MenuItem disabled={rows[0] === rule} onClick={() => onMove(rule.id, rows[0].id)}><ArrowUpToLine />移到顶部</MenuItem>
          <MenuItem disabled={rows.at(-1) === rule} onClick={() => onMove(rule.id, rows.at(-1).id)}><ArrowDownToLine />移到底部</MenuItem>
          <MenuSeparator />
        </>}
        {spec.counterpart && <MenuItem onClick={convert}><ArrowRightLeft />转为{soft ? "硬" : "软"}规则</MenuItem>}
        <MenuItem onClick={() => onChange({ ...rule, id: undefined })}><Copy />复制</MenuItem>
        <MenuItem variant="destructive" onClick={() => onChange(rule, true)}><Trash2 />删除</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function RuleContent({ rule, spec, catalogs, busy, onEdit, onChange, onMove, rows }) {
  const snap = useSnapshot(state);
  const toggle = () => onChange({ ...rule, enabled: !rule.enabled });
  const editable = spec.params.length > 0;
  let detail = ruleSummary(rule, spec, catalogs);
  if (rule.params.statuses) {
    const inPool = new Set(snap.schedule.candidates.map((course) => course.kchId));
    const affected = snap.timetable.entries.filter((entry) =>
      rule.params.statuses.includes(entryStatus(entry)) && inPool.has(entry.kchId) === (rule.type === "keep_current")
    );
    const scope = rule.type === "keep_current" ? "候选中" : "候选外";
    detail = `${scope}的${detail} · ${new Set(affected.map((entry) => entry.kchId || entry.name)).size} 门`;
  }
  return (
    <>
      <Switch aria-label={`${spec.kind === "soft" ? "软" : "硬"}规则 ${spec.label}`}
        disabled={busy} checked={rule.enabled} onCheckedChange={toggle} />
      <Button className="rule-info" variant="ghost" title={detail} disabled={busy}
        aria-label={(editable ? "编辑" : "切换") + spec.label} onClick={editable ? () => onEdit(rule) : toggle}>
        <span className="rule-name">
          <span>{spec.label}</span>
          {detail && <small>{detail}</small>}
        </span>
        {editable && <ChevronRight className="size-3.5 text-muted-foreground" />}
      </Button>
      {!spec.builtin && <RuleActions {...{ rule, spec, rows, busy, onChange, onEdit, onMove }} />}
    </>
  );
}

function SortableRule(props) {
  const { rule, spec, busy, order } = props;
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rule.id, disabled: busy,
  });
  return (
    <li ref={setNodeRef} className="rule-row" data-enabled={rule.enabled} data-dragging={isDragging}
      style={{ transform: CSS.Translate.toString(transform), transition }}>
      <Button ref={setActivatorNodeRef} {...attributes} {...listeners} className="rule-grip" size="icon-xs" variant="ghost"
        aria-label={"拖动排序 " + spec.label} title="拖动排序，或按空格后用上下键移动"><GripVertical /></Button>
      <span className="rule-order" aria-hidden="true">{order}</span>
      <RuleContent {...props} />
    </li>
  );
}

function RuleSection({ kind, rules, catalogs, busy, onEdit, onChange, onReorder }) {
  const soft = kind === "soft";
  const Icon = soft ? SlidersHorizontal : ShieldCheck;
  const title = soft ? "软规则" : "硬规则";
  const specs = catalogs.rules.filter((spec) => spec.kind === kind);
  const rows = rules.filter((rule) => specs.some((spec) => spec.type === rule.type));
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  function move(from, to) {
    if (!to || from === to) return;
    const ids = rows.map((item) => item.id);
    onReorder(arrayMove(rows, ids.indexOf(from), ids.indexOf(to)));
  }
  function add(spec) {
    const next = { type: spec.type, enabled: true, params: spec.defaults };
    if (spec.params.length) onEdit(next);
    else onChange(next);
  }
  const content = rows.map((rule, index) => {
    const spec = specs.find((item) => item.type === rule.type);
    const props = { rule, spec, rows, catalogs, busy, onEdit, onChange, onMove: move, order: index + 1 };
    if (soft) return <SortableRule key={rule.id} {...props} />;
    return <li className="rule-row" key={rule.id} data-enabled={rule.enabled}><RuleContent {...props} /></li>;
  });
  return (
    <section data-kind={kind} className="rule-section" aria-label={title}>
      <header className="rule-header">
        <div>
          <h2><Icon />{title}</h2>
          <p>{soft ? "按 1、2、3…依次比较，前一项打平才看下一项。" : "只有满足全部已启用硬规则的方案才会出现。"}</p>
        </div>
        <Menu>
          <MenuTrigger render={<Button size="sm" variant="outline" disabled={busy} aria-label={"添加" + title} />}>
            <Plus />添加
          </MenuTrigger>
          <MenuPopup align="end">
            {specs.filter((spec) => !spec.builtin).map((spec) => (
              <MenuItem key={spec.type} onClick={() => add(spec)}>{spec.label}</MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </header>
      {soft ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => move(active.id, over?.id)}>
          <SortableContext items={rows.map((item) => item.id)} strategy={verticalListSortingStrategy}>
            <ol aria-label="软规则顺序">{content}</ol>
          </SortableContext>
        </DndContext>
      ) : <ul>{content}</ul>}
      {!rows.length && <p className="p-5 text-center text-sm text-muted-foreground">
        {soft ? "添加偏好后，可拖动或用菜单调整比较顺序" : "暂时没有可用的硬规则"}
      </p>}
    </section>
  );
}

export function RulesTab({ busy }) {
  const app = useAppContext();
  const schedule = useSnapshot(state.schedule);
  const { catalogs, rules: doc } = schedule;
  const [editing, setEditing] = useState(null);
  const specs = new Map(catalogs.rules.map((spec) => [spec.type, spec]));

  function save(rule, remove = false) {
    const original = doc.rules.find((item) => item.id === rule.id);
    let rules;
    if (remove) rules = doc.rules.filter((item) => item.id !== rule.id);
    else if (!original || original.type !== rule.type) {
      rules = [...doc.rules.filter((item) => item.id !== rule.id), rule];
    } else rules = doc.rules.map((item) => item.id === rule.id ? rule : item);
    return app.schedule.saveRules({ rules });
  }

  function reorder(soft) {
    const hard = doc.rules.filter((rule) => specs.get(rule.type).kind === "hard");
    app.schedule.saveRules({ rules: [...hard, ...soft] }).catch(app.showError);
  }

  return (
    <div className="schedule-scroll">
      <div className="rules-layout">
        {["hard", "soft"].map((kind) => (
          <RuleSection key={kind} kind={kind} rules={doc.rules} catalogs={catalogs} busy={busy}
            onEdit={setEditing} onChange={(...args) => save(...args).catch(app.showError)} onReorder={reorder} />
        ))}
      </div>
      {editing && <RuleEditor initial={editing} catalogs={catalogs} busy={busy}
        spec={specs.get(editing.type)} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
