/** Limitele conectării în cont (F4-1). Fără importuri: se folosesc și în browser. */
export const CODE_LENGTH = 6
export const CODE_TTL_MINUTES = 10
export const CODE_MAX_ATTEMPTS = 5
/** Cât așteaptă clientul între două coduri. */
export const RESEND_COOLDOWN_SECONDS = 60
/** Câte coduri pe oră pentru același email. */
export const CODES_PER_HOUR = 5
