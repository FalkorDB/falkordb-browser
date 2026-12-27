export const MIN_SAVED_MESSAGES = 5;
export const MAX_SAVED_MESSAGES = 10;
export const DEFAULT_MAX_SAVED_MESSAGES = 5;

export const isValidMaxSavedMessages = (value: number): boolean => (
    Number.isInteger(value) && value >= MIN_SAVED_MESSAGES && value <= MAX_SAVED_MESSAGES
);

/**
 * The stored "Store latest interactions" value, or the default when it is missing or
 * invalid (e.g. written before the range was enforced). Loading an invalid value would
 * otherwise make every later Browser settings save fail validation.
 */
export const parseMaxSavedMessages = (stored: string | null): number => {
    const value = stored === null ? Number.NaN : Number(stored);
    return isValidMaxSavedMessages(value) ? value : DEFAULT_MAX_SAVED_MESSAGES;
};
