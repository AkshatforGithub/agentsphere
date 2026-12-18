/** Postgres error codes this app turns into friendly 409s. */
export const pgCode = (e: unknown) => (e as { code?: string })?.code;
export const UNIQUE = "23505";
export const EXCLUSION = "23P01";
export const CHECK = "23514";
export const FK = "23503";
