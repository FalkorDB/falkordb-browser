export const MIN_SAVED_MESSAGES = 5;
export const MAX_SAVED_MESSAGES = 10;

export const isValidMaxSavedMessages = (value: number): boolean => (
    Number.isInteger(value) && value >= MIN_SAVED_MESSAGES && value <= MAX_SAVED_MESSAGES
);
