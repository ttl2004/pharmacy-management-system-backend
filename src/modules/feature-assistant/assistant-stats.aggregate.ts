import { addDaysToDateOnly } from 'src/common/utils/date-only.util';

/** Số liệu tin nhắn trong khoảng, gom theo người hỏi. */
export interface MessageRow {
  userId: string;
  fullName: string;
  conversations: number;
  questions: number;
  doneAnswers: number;
  answersWithoutUsage: number;
  ratingUp: number;
  ratingDown: number;
}

/** Số liệu lời gọi mô hình trong khoảng, gom theo ngày VN, người hỏi, model, loại. */
export interface UsageRow {
  day: string;
  userId: string;
  fullName: string;
  model: string;
  kind: 'LLM' | 'EMBEDDING';
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedCalls: number;
}

interface Spend {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

const noSpend = (): Spend => ({ inputTokens: 0, outputTokens: 0, costUsd: 0 });

function addSpend(target: Spend, row: UsageRow): void {
  target.inputTokens += row.inputTokens;
  target.outputTokens += row.outputTokens;
  target.costUsd += row.costUsd;
}

function groupSpendByUser(messages: MessageRow[], usages: UsageRow[]) {
  const users = new Map<string, MessageRow & Spend>();
  const entry = (userId: string, fullName: string) => {
    let found = users.get(userId);
    if (!found) {
      found = {
        userId,
        fullName,
        conversations: 0,
        questions: 0,
        doneAnswers: 0,
        answersWithoutUsage: 0,
        ratingUp: 0,
        ratingDown: 0,
        ...noSpend(),
      };
      users.set(userId, found);
    }
    return found;
  };
  for (const row of messages) Object.assign(entry(row.userId, row.fullName), row);
  for (const row of usages) addSpend(entry(row.userId, row.fullName), row);
  return [...users.values()];
}

function groupByDay(usages: UsageRow[], from: string, to: string) {
  const days = new Map<string, { date: string } & Spend>();
  for (let date = from; date <= to; date = addDaysToDateOnly(date, 1)) days.set(date, { date, ...noSpend() });
  for (const row of usages) {
    const day = days.get(row.day);
    if (day) addSpend(day, row);
  }
  return [...days.values()];
}

function groupByModel(usages: UsageRow[]) {
  const models = new Map<
    string,
    { model: string; kind: 'llm' | 'embedding'; calls: number; unpricedCalls: number } & Spend
  >();
  for (const row of usages) {
    const key = `${row.kind}:${row.model}`;
    const found = models.get(key) ?? {
      model: row.model,
      kind: row.kind === 'LLM' ? ('llm' as const) : ('embedding' as const),
      calls: 0,
      unpricedCalls: 0,
      ...noSpend(),
    };
    found.calls += row.calls;
    found.unpricedCalls += row.unpricedCalls;
    addSpend(found, row);
    models.set(key, found);
  }
  return [...models.values()].sort((a, b) => b.costUsd - a.costUsd || b.inputTokens - a.inputTokens);
}

export function buildAssistantStats(
  messageRows: MessageRow[],
  usageRows: UsageRow[],
  { from, to, userId }: { from: string; to: string; userId?: string },
) {
  // Danh sách để lọc lấy trước khi lọc, nếu không chọn một người là mất những người còn lại.
  const everyone = groupSpendByUser(messageRows, usageRows)
    .map(({ userId, fullName }) => ({ userId, fullName }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'vi'));
  const mine = <T extends { userId: string }>(rows: T[]) => (userId ? rows.filter((r) => r.userId === userId) : rows);
  const messages = mine(messageRows);
  const usages = mine(usageRows);
  const byUser = groupSpendByUser(messages, usages).sort((a, b) => b.costUsd - a.costUsd || b.questions - a.questions);
  const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);

  return {
    from,
    to,
    totals: {
      costUsd: sum(usages, (r) => r.costUsd),
      unpricedCalls: sum(usages, (r) => r.unpricedCalls),
      inputTokens: sum(usages, (r) => r.inputTokens),
      outputTokens: sum(usages, (r) => r.outputTokens),
      // Mỗi cuộc thuộc đúng một người nên cộng theo người không đếm trùng.
      conversations: sum(messages, (r) => r.conversations),
      questions: sum(messages, (r) => r.questions),
      doneAnswers: sum(messages, (r) => r.doneAnswers),
      answersWithoutUsage: sum(messages, (r) => r.answersWithoutUsage),
      ratingUp: sum(messages, (r) => r.ratingUp),
      ratingDown: sum(messages, (r) => r.ratingDown),
    },
    daily: groupByDay(usages, from, to),
    byModel: groupByModel(usages),
    byUser: byUser.map(({ doneAnswers: _done, answersWithoutUsage: _missing, ...user }) => user),
    users: everyone,
  };
}
