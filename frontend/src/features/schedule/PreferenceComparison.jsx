import { ChartNoAxesColumn, Check } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle, DialogTrigger } from "../../components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { ruleSummary } from "./rules.js";

export function PreferenceComparison({ plans, plan, rules, catalogs }) {
  const compared = plans.slice(0, 3);
  if (plan.index >= 3) compared.push(plan);
  const rows = plan.preferences.map(({ id }) => {
    const rule = rules.find((item) => item.id === id);
    const spec = catalogs.rules.find((item) => item.type === rule.type);
    return { id, label: spec.label, detail: ruleSummary(rule, spec, catalogs) };
  });
  const decisive = plan.preferences.findIndex((pref, i) => plans[0].preferences[i].score !== pref.score);
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <ChartNoAxesColumn />偏好对比
      </DialogTrigger>
      <DialogPopup className="max-w-3xl" closeProps={{ "aria-label": "关闭" }}>
        <DialogHeader>
          <DialogTitle className="text-base">按偏好顺序对比</DialogTitle>
          <DialogDescription className="text-xs">
            {plan.index === 0 && "从第一行开始比较，结果相同时再看下一行。"}
            {plan.index > 0 && (decisive === -1
              ? `方案 1 与方案 ${plan.index + 1} 在所有偏好上打平。`
              : `方案 1 在「${rows[decisive].label}」上首次领先方案 ${plan.index + 1}。`)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel plain className="overflow-y-auto px-4">
          <Table className="preference-comparison text-xs">
            <TableHeader>
              <TableRow>
                <TableHead>软规则</TableHead>
                {compared.map((item) => (
                  <TableHead key={item.index} className="text-center" data-active={item.index === plan.index}>
                    方案 {item.index + 1}
                    {item.index === plan.index && <Check className="ms-1 inline size-3" aria-label="当前方案" />}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ id, label, detail }, index) => {
                const scores = compared.map((item) => item.preferences[index].score);
                const best = Math.max(...scores);
                const tied = scores.every((value) => value === best);
                return (
                  <TableRow key={id} data-decisive={index === decisive}>
                    <TableCell>
                      <span>{label}</span>
                      {detail && <small>{detail}</small>}
                    </TableCell>
                    {compared.map((item) => (
                      <TableCell key={item.index} className="text-center" data-active={plan.index === item.index}>
                        <span className={!tied && item.preferences[index].score === best ? "text-success-foreground" : ""}>
                          {item.preferences[index].text}
                        </span>
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
