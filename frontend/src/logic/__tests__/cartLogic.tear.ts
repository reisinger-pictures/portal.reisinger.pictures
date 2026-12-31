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

type ItemSnapshot = Pick<CartItem, "photoId" | "tier" | "price">;

function snapshot(items: CartItem[]): ItemSnapshot[] {
    return items.map(({ photoId, tier, price }) => ({ photoId, tier, price }));
}

type Act =
    | ({ op: "add" } & ItemSnapshot)
    | { op: "remove"; photoId: string }
    | { op: "persist" }
    | { op: "reload" };

interface Reply {
    items: ItemSnapshot[];
    ok?: boolean;
}

interface Snap {
    items: ItemSnapshot[];
}

interface State {
    lastPersistedItems: ItemSnapshot[];
}

const POOL: ItemSnapshot[] = [
    { photoId: "p1", tier: "web", price: 1000 },
    { photoId: "p1", tier: "print", price: 1500 },
    { photoId: "p2", tier: "web", price: 2500 },
    { photoId: "p2", tier: "original", price: 3500 },
    { photoId: "p3", tier: "web", price: 499 },
];
const PHOTO_IDS = [...new Set(POOL.map((p) => p.photoId))];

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
                svc.add({ photoId: a.photoId, tier: a.tier, price: a.price });
                return { items: snapshot(svc.list()) };
            case "remove":
                svc.remove(a.photoId);
                return { items: snapshot(svc.list()) };
            case "persist":
                return {
                    ok: svc.persist(),
                    items: snapshot(svc.list()),
                };
            case "reload":
                svc.reload();
                return { items: snapshot(svc.list()) };
        }
    },
    observe: (svc) => ({
        items: snapshot(svc.list()),
    }),
});

export default test<Act, State, { cart: typeof cartHost }>({
    id: "cart-logic",
    maxSteps: 10,
    concurrency: 2,
    hosts: { cart: cartHost },
    state: () => ({ lastPersistedItems: [] }),
    choices(): Choice<Act>[] {
        return [
            ...POOL.map((p) =>
                choice<Act>({ op: "add", ...p }, 3),
            ),
            ...PHOTO_IDS.map((photoId) => choice<Act>({ op: "remove", photoId })),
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
        // way. The persist reply carries the items actually written at
        // execution time, and replies arrive in execution order, so this
        // tracks storage exactly.
        const result = reply as Reply;
        const action = sent.action;
        switch (action.op) {
            case "add": {
                const { photoId, tier, price } = action;
                expect(result.items.filter((i) => i.photoId === photoId), "add-replaces-with-requested-variant")
                    .toEqual([{ photoId, tier, price }]);
                break;
            }
            case "remove":
                expect(result.items.some((i) => i.photoId === action.photoId), "remove-deletes-requested-photo")
                    .toEqual(false);
                break;
            case "persist":
                expect(result.ok, "persist-succeeds").toEqual(true);
                w.state.lastPersistedItems = result.items;
                break;
            case "reload":
                expect(result.items, "reload-matches-persisted-variants-and-order")
                    .toEqual(w.state.lastPersistedItems);
                break;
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
            w.snapshots.cart.items.every((i) => POOL.some((p) => p.photoId === i.photoId && p.tier === i.tier && p.price === i.price)),
            "variants-from-pool",
        ).toEqual(true);
    },
});
