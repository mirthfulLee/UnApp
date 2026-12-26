import { tr } from "./i18n.ts";
import {
  blankWorkspace,
  createList,
  iso,
  shift,
  slot,
  startPlan,
  uid,
  type Workspace,
} from "./model.ts";

/**
 * Builds a sample pre-populated workspace strictly for explicit Showcase /
 * automated test fixtures. Production fresh sessions ALWAYS boot with
 * `blankWorkspace()` (0 tasks, clean Welcome Screen).
 */
export function seed(): Workspace {
  const day = iso();
  const event = (title: string, start: string, length = 60, date = day) => ({
    ...slot(date, start, length),
    title,
    id: uid(),
  });
  const meeting = event(tr("项目评审会"), "14:00");
  const s = blankWorkspace();
  s.events = [
    event(tr("设计同步"), "11:00"),
    meeting,
    event(tr("客户沟通"), "15:00"),
    event(tr("健身训练"), "18:00"),
    event(tr("团队周会"), "10:00", 60, shift(day, 1)),
  ];
  createList(s, tr("出差准备"), [tr("确认高铁车次"), tr("预订酒店"), tr("整理演示材料")]);
  const list = createList(s, tr("今日待办"), [
    tr("整理评审材料"),
    tr("回复客户邮件"),
    tr("更新项目进度"),
    tr("预约牙医"),
    tr("发出周会邀请"),
  ]);
  list.items[0].important = true;
  list.items[4].done = true;
  startPlan(s, meeting, slot(day, "15:00"));
  return s;
}
