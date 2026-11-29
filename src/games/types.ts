export type BoardGameId = "chess" | "checkers" | "battleship";
export type Difficulty = "easy" | "medium" | "hard";

export interface GameStatsEntry {
  wins: number;
  losses: number;
  draws: number;
  streak: number;
}

export type AllGameStats = Record<BoardGameId, GameStatsEntry>;

export const GAME_META: Record<
  BoardGameId,
  {
    title: string;
    subtitle: string;
    description: string;
    badge: string;
    rulesHint: string;
  }
> = {
  chess: {
    title: "Шахматы",
    subtitle: "Классика FIDE · дебюты и тактика",
    description: "Рокировки, взятие на проходе, дебютный репертуар и спокойная партия без лишнего шума.",
    badge: "8×8 · FIDE",
    rulesHint: "Ходите кликом или перетаскиванием фигуры.",
  },
  checkers: {
    title: "Русские шашки",
    subtitle: "Дамки через всё поле · бой назад",
    description: "Настоящие русские правила: обязательный бой вперёд и назад, серии прыжков и дальнобойные дамки.",
    badge: "8×8 · Русские",
    rulesHint: "Бить обязательно. Простая шашка бьёт и вперёд, и назад; дамка ходит на любое число полей.",
  },
  battleship: {
    title: "Морской бой",
    subtitle: "Флот 10 кораблей · честная охота",
    description: "Линкор, крейсера, эсминцы и катера. Джарвис не подглядывает в ваше поле, а вычисляет вероятности.",
    badge: "10×10 · Флот",
    rulesHint: "Попадание даёт повторный залп. Вокруг потопленного корабля вода открывается автоматически.",
  },
};

export const DIFFICULTY_LABELS: Record<Difficulty, { label: string; sub: string }> = {
  easy: { label: "Лёгкий", sub: "Тёплая разминка" },
  medium: { label: "Соперник", sub: "Крепкий клубный уровень" },
  hard: { label: "Мастер", sub: "Глубокий расчёт" },
};
