import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
    addToCartPure,
    calculateTotalAmount,
    loadCartItems,
    persistCartItems,
    removeFromCartPure,
} from "../cartLogic";
import type { CartItem } from "../CartContext";

const CART_KEY = "cart-key";

interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

class MemoryStorage implements StorageLike {
    readonly #map = new Map<string, string>();

    getItem(key: string): string | null {
        return this.#map.get(key) ?? null;
    }

    setItem(key: string, value: string): void {
        this.#map.set(key, value);
    }

    removeItem(key: string): void {
        this.#map.delete(key);
    }
}

class CartService {
    items: CartItem[] = [];

    constructor(readonly storage: MemoryStorage) {}

    add(item: CartItem): void {
        this.items = addToCartPure(this.items, item);
    }

    remove(photoId: string): void {
        this.items = removeFromCartPure(this.items, photoId);
    }

    persist(): boolean {
        return persistCartItems(CART_KEY, this.items);
    }

    reload(): void {
        this.items = loadCartItems(this.storage.getItem(CART_KEY)).items;
    }

    list(): CartItem[] {
        return this.items;
    }
}

type Act =
    | { op: "add"; photoId: string; price: number }
    | { op: "remove"; photoId: string }
    | { op: "persist" }
    | { op: "reload" };

interface Reply {
    photoIds: string[];
    ok?: boolean;
}

interface Snap {
    items: { photoId: string; price: number }[];
}

interface State {
    lastPersistedIds: string[];
}

const POOL: { photoId: string; price: number }[] = [
    { photoId: "p1", price: 1000 },
    { photoId: "p2", price: 2500 },
    { photoId: "p3", price: 499 },
];

const cartHost = host<CartService, Act, Reply, Snap>({
    open: () => {
        const storage = new MemoryStorage();
        Object.defineProperty(globalThis, "localStorage", {
            value: storage,
            configurable: true,
            writable: true,
        });
        Object.defineProperty(globalThis, "sessionStorage", {
            value: new MemoryStorage(),
            configurable: true,
            writable: true,
        });
        return new CartService(storage);
    },
    act: (svc, a) => {
        switch (a.op) {
            case "add":
                svc.add({ photoId: a.photoId, tier: "web", price: a.price });
                return { photoIds: svc.list().map((i) => i.photoId) };
            case "remove":
                svc.remove(a.photoId);
                return { photoIds: svc.list().map((i) => i.photoId) };
            case "persist":
                return {
                    ok: svc.persist(),
                    photoIds: svc.list().map((i) => i.photoId),
                };
            case "reload":
                svc.reload();
                return { photoIds: svc.list().map((i) => i.photoId) };
        }
    },
    observe: (svc) => ({
        items: svc.list().map((i) => ({ photoId: i.photoId, price: i.price })),
    }),
});

export default test<Act, State, { cart: typeof cartHost }>({
    id: "cart-logic",
    maxSteps: 10,
    concurrency: 2,
    hosts: { cart: cartHost },
    state: () => ({ lastPersistedIds: [] }),
    choices(): Choice<Act>[] {
        return [
            ...POOL.map((p) =>
                choice<Act>({ op: "add", photoId: p.photoId, price: p.price }, 3),
            ),
            ...POOL.map((p) => choice<Act>({ op: "remove", photoId: p.photoId })),
            choice<Act>({ op: "persist" }),
            choice<Act>({ op: "reload" }),
        ];
    },
    act(w, a) {
        w.hosts.cart.send(a);
    },
    reply(w, sent, reply) {
        // State is set here, not in act(): in a concurrent round every act()
        // hook runs before any host act executes, so an act()-time capture
        // from the live list lags (or anticipates) mutations in the same
        // round — [add | persist] and [reload | persist] both broke that
        // way. The persist reply carries the ids actually written at
        // execution time, and replies arrive in execution order, so this
        // tracks storage exactly.
        if (sent.action.op === "persist") {
            w.state.lastPersistedIds = [...(reply as Reply).photoIds].sort();
        }
        if (sent.action.op === "reload") {
            const reloaded = [...(reply as Reply).photoIds].sort();
            expect(reloaded, "reload-matches-persisted").toEqual(
                w.state.lastPersistedIds,
            );
        }
    },
    check(w) {
        const ids = w.snapshots.cart.items.map((i) => i.photoId);
        expect(new Set(ids).size, "photo-ids-unique").toEqual(ids.length);
        const sumOfSnapshotPrices = w.snapshots.cart.items.reduce(
            (sum, i) => sum + i.price,
            0,
        );
        expect(
            calculateTotalAmount(w.apps.cart.list()),
            "total-equals-sum-of-prices",
        ).toEqual(sumOfSnapshotPrices);
        expect(
            ids.every((id) => POOL.some((p) => p.photoId === id)),
            "ids-from-pool",
        ).toEqual(true);
    },
});
