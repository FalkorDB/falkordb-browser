export function normalizeAttributeKey(key: string): string {
    return key.trim();
}

export function hasAttributeKey(existingKeys: readonly string[], key: string): boolean {
    const normalizedKey = normalizeAttributeKey(key);
    return existingKeys.some(existingKey => normalizeAttributeKey(existingKey) === normalizedKey);
}
