/**
 * One updater subscription per renderer, keyed by `webContents.id`: a reload
 * replaces the old one, a destroyed renderer drops it, quitting clears them
 * all. Pure, as in OpenCode's updater-subscriptions.
 */
export function createSubscriptions() {
  const subscriptions = new Map<number, () => void>();

  const remove = (id: number) => {
    subscriptions.get(id)?.();
    subscriptions.delete(id);
  };

  return {
    set(id: number, unsubscribe: () => void) {
      remove(id);
      subscriptions.set(id, unsubscribe);
    },
    delete: remove,
    clear() {
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    },
    get size() {
      return subscriptions.size;
    },
  };
}
