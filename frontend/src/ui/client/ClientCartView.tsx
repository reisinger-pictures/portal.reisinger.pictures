import {useEffect, useState} from 'react';
import {CartItem, useCart} from '../../logic/CartContext';
import type {VolumeLicensingResult} from '../../logic/CartContext';
import {splitTotalEvenly} from '../../logic/cartLogic';
import {useUI} from '../components/UIContext';
import {apiMutate, type ApiError, type CheckoutResponse} from '../../api';
import {useAuth} from '../../logic/useAuth';
import {usePermissions} from '../../logic/usePermissions';
import useCoupon, {calculateCouponDiscount} from '../../logic/useCoupon';
import {UserRole} from '../../logic/useUsers';
import {useForm} from 'react-hook-form';
import {zodResolver} from '@hookform/resolvers/zod';
import {z} from 'zod';
import {Link, useNavigate, useSearchParams} from 'react-router-dom';

import {t} from "@lingui/core/macro";
import {Trans} from "@lingui/react/macro";
import PageLayout from '../components/PageLayout';

import {
    clearCheckoutSession,
    createCheckoutCartMarker,
    loadOrCreateCheckoutSession,
    replaceCheckoutSession
} from '../../logic/checkoutSession';
import {CartItemList} from './components/CartItemList';
import {TurnstileWidget} from './components/TurnstileWidget';
import CouponInput from './components/CouponInput';
import {assignLocation, isHostedCheckoutUrl} from '../../logic/hostedCheckout';
import {mollieMethodOptions} from '../../logic/mollieMethods';
import {useMolliePaymentMethods} from '../../logic/useMolliePaymentMethods';
import {formatMoney} from '../../logic/utils';
import {useMediaQuery} from '../../logic/useMediaQuery';

// Schema-Factory (kein module-scope `t` — siehe frontend/AGENTS.md, Lingui-Regel)
const createCheckoutSchema = () => z.object({
    billing_name: z.string().min(2, t`Name ist erforderlich`),
    billing_company: z.string().optional(),
    billing_street: z.string().min(3, t`Straße ist erforderlich`),
    billing_zip: z.string().min(4, t`PLZ ist erforderlich`),
    billing_city: z.string().min(2, t`Ort ist erforderlich`),
    quote_message: z.string().optional(),
    agb_accepted: z.literal(true, {message: t`Zustimmung erforderlich`}),
    withdrawal_waived: z.boolean().optional()
});

type CheckoutFormValues = z.infer<ReturnType<typeof createCheckoutSchema>>;

const hasApiErrorFlag = (error: unknown, status: number, flag: string): boolean => {
    if (!(error instanceof Error)) return false;
    const apiError = error as ApiError;
    if (apiError.status !== status || typeof apiError.info !== 'object' || apiError.info === null) {
        return false;
    }
    return (apiError.info as Record<string, unknown>)[flag] === true;
};

const isTurnstileRequiredError = (error: unknown) => hasApiErrorFlag(error, 403, 'turnstile_required');
const isIdempotencyConflict = (error: unknown) => hasApiErrorFlag(error, 409, 'idempotency_conflict');

interface CouponScopeContext {
    galleryIds: string[];
    metaGalleryIds: string[];
    validationContextKey: string;
}

const couponScopeContextForCart = (
    items: CartItem[],
    volumeLicensing: VolumeLicensingResult | undefined,
    quoteToken: string | null,
    enabled: boolean,
): CouponScopeContext => {
    let eligibleItems: CartItem[];
    if (volumeLicensing?.groups === undefined) {
        // Legacy pricing results did not expose groups; before mixed-cart
        // grouping, every non-quote item belonged to the volume scope.
        eligibleItems = items.filter(item => !item.isQuote);
    } else {
        const volumePhotoIds = new Set(
            volumeLicensing.groups
                .filter(group => group.isVolumePricing)
                .flatMap(group => group.items.map(item => item.photoId)),
        );
        eligibleItems = items.filter(item => !item.isQuote && volumePhotoIds.has(item.photoId));
    }

    const galleryIds = Array.from(new Set(
        eligibleItems
            .map(item => item.galleryId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
    )).sort();
    const metaGalleryIds = Array.from(new Set(
        eligibleItems
            .map(item => item.galleryGroupId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
    )).sort();
    // Include the complete cart identity, not only coupon-eligible volume
    // items. Otherwise a scope/quote item mutation could leave a previously
    // validated coupon attached to a different cart.
    const identityItems = items
        .map(item => ({
            photoId: item.photoId,
            tier: item.tier,
            galleryId: item.galleryId ?? null,
            galleryGroupId: item.galleryGroupId ?? null,
            isQuote: item.isQuote === true,
        }))
        .sort((a, b) => a.photoId.localeCompare(b.photoId));
    const itemPrices = Object.entries(volumeLicensing?.volumeItemPrices ?? {})
        .sort(([left], [right]) => left.localeCompare(right));

    return {
        galleryIds,
        metaGalleryIds,
        validationContextKey: JSON.stringify({
            enabled,
            quoteToken,
            items: identityItems,
            volumeSubtotalCents: volumeLicensing?.volumeSubtotalCents ?? null,
            itemPrices,
        }),
    };
};

export default function ClientCartView() {
    "use no memo";
    const {items, quoteToken, setQuoteToken, removeFromCart, totalAmount, clearCart, addToCart, volumeLicensing, unresolvedItemCount} = useCart();
    // Server rule (CheckoutService::validateItems): one isQuote item turns
    // the whole order into a quote request — no payment is taken for any
    // item in the cart. The cart UI mirrors this exactly (KK-04).
    const hasQuotes = items.some(i => i.isQuote);
    // KK-06: scope-licence items (useCaseId) carry client-computed preview
    // prices; the charge is built server-side from the catalog, so the cart
    // must not present their sum as final.
    const scopeItemCount = items.filter(i => i.useCaseId && !i.isQuote).length;
    const hasVolumePricing = volumeLicensing?.isVolumePricing ?? true;
    const volumeSubtotalCents = volumeLicensing?.volumeSubtotalCents;
    const volumeItemPrices = Object.values(volumeLicensing?.volumeItemPrices ?? {});
    const couponEligible = !hasQuotes && quoteToken === null && hasVolumePricing;
    const couponScopeContext = couponScopeContextForCart(
        items,
        volumeLicensing,
        quoteToken,
        couponEligible,
    );
    const {showToast} = useUI();
    const {user, mutate: mutateUser} = useAuth();
    const userId = user?.id ?? null;
    const {isPowerUser, isAdmin} = usePermissions();
    const couponState = useCoupon({
        galleryId: couponScopeContext.galleryIds,
        metaGalleryId: couponScopeContext.metaGalleryIds,
        validationContextKey: couponScopeContext.validationContextKey,
        pricedTotalCents: volumeSubtotalCents,
        eligibleItemPricesCents: volumeItemPrices,
        enabled: couponEligible,
    });
    const {couponCode, coupon: appliedCoupon, isValid: isCouponValid, discount: couponDiscount, removeCoupon} = couponState;
    const currentCouponDiscount = volumeSubtotalCents !== undefined && appliedCoupon
        ? calculateCouponDiscount(appliedCoupon, volumeSubtotalCents, volumeItemPrices)
        : couponDiscount;
    const effectiveCouponDiscount = couponEligible && isCouponValid && typeof currentCouponDiscount === 'number'
        ? Math.min(Math.max(0, currentCouponDiscount), Math.max(0, totalAmount))
        : 0;
    const netTotalAmount = hasQuotes
        ? 0
        : Math.max(0, totalAmount - effectiveCouponDiscount);
    // KK-02: German euro text for the submit/sticky labels (cents stay in state).
    const formattedNetTotalAmount = formatMoney(netTotalAmount);
    const isFreeCheckout = !hasQuotes
        && quoteToken === null
        && totalAmount > 0
        && effectiveCouponDiscount >= totalAmount;
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const [pendingOrderId, setPendingOrderId] = useState<string | null>(null);
    const [paymentRecoveryPending, setPaymentRecoveryPending] = useState(false);
    const [turnstileRequired, setTurnstileRequired] = useState(false);
    const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
    const [turnstileWidgetVersion, setTurnstileWidgetVersion] = useState(0);
    const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim() ?? '';

    // KK-02: below the lg breakpoint the sticky cart bar (bottom of the render)
    // carries the submit instead of the in-form button, so exactly one submit
    // button exists at any viewport width.
    const isBelowLg = useMediaQuery('(max-width: 1023px)');

    const [paymentMethod, setPaymentMethod] = useState<'mollie' | 'invoice'>('mollie');
    const [mollieMethod, setMollieMethod] = useState<string | null>(null);
    const allowedMollieMethods = useMolliePaymentMethods();
    const mollieOptions = mollieMethodOptions(allowedMollieMethods);
    const selectedMollieMethod = mollieMethod !== null && mollieOptions.some(option => option.id === mollieMethod)
        ? mollieMethod
        : (mollieOptions[0]?.id ?? null);
    const cartMarker = createCheckoutCartMarker(items, quoteToken);

    const checkoutSchema = createCheckoutSchema();

    const isImmediateOnlineCheckout = !hasQuotes && paymentMethod === 'mollie' && netTotalAmount > 0;

    const getCheckoutRecovery = () => (
        userId && items.length > 0
            ? loadOrCreateCheckoutSession(userId, cartMarker)
            : null
    );

    const rotateCheckoutRecovery = () => {
        if (userId) replaceCheckoutSession(userId, cartMarker);
    };

    const handlePaymentMethodChange = (method: 'mollie' | 'invoice') => {
        if (paymentRecoveryPending) return;
        setPaymentMethod(method);
        const nextIsImmediateOnline = !hasQuotes && method === 'mollie' && netTotalAmount > 0;
        if (!nextIsImmediateOnline) {
            setTurnstileRequired(false);
            setTurnstileToken(null);
            setTurnstileWidgetVersion(version => version + 1);
        }
    };

    const incomingToken = searchParams.get('quote_token');
    useEffect(() => {
        if (!incomingToken) return;

        // Quote decoding is a public token endpoint. Keep it on a direct fetch
        // (no centralized auth refresh), but make the request cancellable so a
        // changed URL/unmounted cart can never apply an older quote.
        const controller = new AbortController();
        let cancelled = false;

        const decodeQuote = async () => {
            try {
                const res = await fetch('/api/orders/quote-decode?token=' + encodeURIComponent(incomingToken), {
                    signal: controller.signal
                });
                if (cancelled || controller.signal.aborted) return;
                const data = await res.json();
                if (cancelled || controller.signal.aborted) return;
                if (!res.ok || !data.photos || data.price === undefined) {
                    // Expired / invalid / tampered token — do NOT clear the cart.
                    showToast('error', data.error || t`Angebot ist abgelaufen — bitte kontaktieren Sie den Fotografen.`);
                    return;
                }
                if (userId) clearCheckoutSession(userId);
                clearCart();
                const perPhotoPrices = splitTotalEvenly(data.price, data.photos.length);
                data.photos.forEach((pid: string, index: number) => {
                    addToCart({
                        photoId: pid,
                        filename: 'Individuelles Angebot',
                        tier: 'original',
                        price: perPhotoPrices[index],
                        isQuote: false,
                        notes: ''
                    });
                });
                setQuoteToken(incomingToken);
                showToast('info', t`Angebot aus Link wiederhergestellt.`);
                const newParams = new URLSearchParams(window.location.search);
                newParams.delete('quote_token');
                const cleanPath = window.location.pathname + (newParams.toString() ? '?' + newParams.toString() : '');
                window.history.replaceState(null, '', cleanPath);
            } catch (err) {
                if (cancelled || controller.signal.aborted) return;
                console.error('Token Decode Error:', err);
                // KK-19: a failed network decode must not stay silent — the
                // customer would otherwise stare at an unchanged cart.
                showToast('error', t`Das Angebot aus dem Link konnte nicht geladen werden. Bitte versuche es später erneut oder kontakte den Fotografen.`);
            }
        };

        void decodeQuote();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [incomingToken, userId, clearCart, addToCart, setQuoteToken, showToast]);

    const {register, handleSubmit, reset, setError, formState: {errors, isSubmitting, isDirty}} = useForm<CheckoutFormValues>({
        resolver: zodResolver(checkoutSchema),
        defaultValues: {
            billing_name: '',
            billing_company: '',
            billing_street: '',
            billing_zip: '',
            billing_city: '',
            quote_message: ''
        }
    });

    useEffect(() => {
        // SWR may revalidate the auth response on focus. Do not replace values
        // the customer has already edited, including consent checkboxes.
        if (user && !isDirty) {
            reset({
                billing_name: user.billing_name || user.name || '',
                billing_company: user.billing_company || '',
                billing_street: user.billing_street || '',
                billing_zip: user.billing_zip || '',
                billing_city: user.billing_city || '',
                quote_message: ''
            });
        }
    }, [user, reset, isDirty]);

    // KK-01: every required-field error is rendered as German text tied to
    // its control (stable id + aria-describedby) and listed in a summary at
    // the top of the form whose links focus the offending field — including
    // the AGB/Widerruf checkboxes, which can sit below the fold.
    const checkoutFieldErrors = ([
        {field: 'billing_name', inputId: 'checkout-billing-name', label: t`Vor- & Nachname`},
        {field: 'billing_street', inputId: 'checkout-billing-street', label: t`Straße & Hausnummer`},
        {field: 'billing_zip', inputId: 'checkout-billing-zip', label: t`PLZ`},
        {field: 'billing_city', inputId: 'checkout-billing-city', label: t`Ort`},
        {field: 'agb_accepted', inputId: 'checkout-agb-accepted', label: t`Allgemeine Geschäftsbedingungen und Lizenzvereinbarungen`},
        {field: 'withdrawal_waived', inputId: 'checkout-withdrawal-waived', label: t`Verzicht auf das Widerrufsrecht`},
    ] as const).flatMap(entry => {
        const message = errors[entry.field]?.message;
        return message ? [{...entry, message}] : [];
    });

    const focusCheckoutField = (inputId: string) => {
        document.getElementById(inputId)?.focus();
    };

    const handleUpdateItem = (item: CartItem, field: string, value: string) => {
        const updatedItem = {...item, [field]: value};
        addToCart(updatedItem);
    };

    const onCheckout = async (data: CheckoutFormValues) => {
        if (!hasQuotes && !data.withdrawal_waived) {
            setError('withdrawal_waived', {type: 'manual', message: t`Verzicht auf Widerruf ist zwingend erforderlich`});
            focusCheckoutField('checkout-withdrawal-waived');
            showToast('error', t`Bitte bestätige den Verzicht auf das Widerrufsrecht.`);
            return;
        }
        if (turnstileRequired && !isImmediateOnlineCheckout) {
            setTurnstileRequired(false);
            setTurnstileToken(null);
            setTurnstileWidgetVersion(version => version + 1);
        }
        if (isImmediateOnlineCheckout && turnstileRequired && !turnstileSiteKey) {
            showToast('error', t`Die Sicherheitsprüfung ist nicht konfiguriert. Bitte wende dich an den Support.`);
            return;
        }
        if (isImmediateOnlineCheckout && turnstileRequired && !turnstileToken) {
            showToast('info', t`Bitte bestätige zuerst die Sicherheitsprüfung.`);
            return;
        }

        const checkoutRecovery = getCheckoutRecovery();
        if (!checkoutRecovery) return;

        const turnstileTokenForRequest = isImmediateOnlineCheckout && turnstileRequired ? turnstileToken : null;
        try {
            const payload: Record<string, unknown> = {
                items,
                    quote_token: quoteToken,
                billing_name: data.billing_name,
                billing_company: data.billing_company,
                billing_street: data.billing_street,
                billing_zip: data.billing_zip,
                billing_city: data.billing_city,
                payment_method: paymentMethod,
                quote_message: data.quote_message,
                withdrawal_waived: !!data.withdrawal_waived,
                coupon_code: couponEligible && isCouponValid && couponCode ? couponCode : null
            };
            if (turnstileTokenForRequest) payload.turnstile_token = turnstileTokenForRequest;
            if (paymentMethod === 'mollie' && selectedMollieMethod !== null) {
                // Absent is also valid (the server uses the first allowlist
                // entry); sending the visibly preselected entry keeps the
                // customer's choice explicit.
                payload.mollie_method = selectedMollieMethod;
            }

            const response = await apiMutate<CheckoutResponse>('/api/orders/checkout', 'POST', payload, {
                headers: {'Idempotency-Key': checkoutRecovery.idempotencyKey}
            });

            if (response.checkout_url) {
                // The hosted checkout is the only payment UI. The cart and the
                // checkout identity stay intact: returning without paying
                // resumes this same attempt instead of creating a second one.
                if (!isHostedCheckoutUrl(response.checkout_url)) {
                    showToast('error', t`Die Zahlungsseite konnte nicht sicher geöffnet werden. Bitte wende dich an den Support.`);
                    return;
                }
                setPendingOrderId(response.order_id ?? null);
                setTurnstileToken(null);
                assignLocation(response.checkout_url);
                return;
            }

            if (response.payment_pending) {
                // The provider state is not final yet. Keep the recovery session
                // and let the customer re-check the order on the return view.
                setPaymentRecoveryPending(true);
                setTurnstileRequired(false);
                setTurnstileToken(null);
                setPendingOrderId(response.order_id ?? null);
                showToast('info', t`Die Zahlung wird derzeit geprüft. Bitte später erneut prüfen.`);
            } else if (response.success) {
                setPaymentRecoveryPending(false);
                setTurnstileRequired(false);
                setTurnstileToken(null);
                if (userId) clearCheckoutSession(userId);
                const invoiceNumber = response.invoice_number;
                const successMessage = hasQuotes
                    ? t`Angebot erfolgreich angefragt!`
                    : invoiceNumber
                        ? t`Bestellung erfolgreich! (Beleg: ${invoiceNumber})`
                        : t`Bestellung erfolgreich!`;
                showToast('success', successMessage);
                clearCart();
                removeCoupon();
                await mutateUser();
                navigate('/orders');
            }
        } catch (error: unknown) {
            if (turnstileTokenForRequest) {
                setTurnstileToken(null);
                setTurnstileWidgetVersion(version => version + 1);
            }
            if (isIdempotencyConflict(error)) {
                rotateCheckoutRecovery();
            }
            if (isImmediateOnlineCheckout && isTurnstileRequiredError(error)) {
                setTurnstileRequired(true);
                if (turnstileSiteKey) {
                    showToast('info', t`Bitte bestätige die Sicherheitsprüfung und versuche es erneut.`);
                } else {
                    showToast('error', t`Die Sicherheitsprüfung ist nicht konfiguriert. Bitte wende dich an den Support.`);
                }
                return;
            }
            showToast('error', error instanceof Error ? error.message : t`Fehler beim Checkout.`);
        }
    };

    return (
        <PageLayout currentView="cart">
            {/* pb-28 on small screens keeps the last form controls reachable above the mobile sticky bar (KK-02). */}
            <div className="container mx-auto p-4 pb-28 md:p-8 md:pb-28 lg:pb-8 max-w-6xl">
                <h1 className="text-3xl font-bold mb-8 flex items-center gap-2">
                    <span className="iconify mdi--cart text-primary"></span> <Trans>Dein Warenkorb</Trans>
                </h1>

                {(!user) && (
                    <div className="alert bg-base-100 border border-base-300 shadow-sm mb-8" role="status">
                        <span className="loading loading-spinner"></span>
                        <span><Trans>Lade Rechnungsdaten …</Trans></span>
                    </div>
                )}

                {items.length === 0 ? (
                    <div
                        className="flex flex-col items-center justify-center py-20 opacity-50 bg-base-100 rounded-box border border-base-300">
                        <span className="iconify mdi--cart-off text-6xl mb-4"></span>
                        <p className="text-xl"><Trans>Dein Warenkorb ist leer.</Trans></p>
                        <Link to="/" className="btn btn-outline mt-6"><Trans>Zurück zur Startseite</Trans></Link>
                    </div>
                ) : (
                    <>
                    <div className="grid grid-cols-1 lg:grid-cols-5 gap-8">

                        {unresolvedItemCount > 0 && (
                            <div role="status" data-testid="cart-price-pending"
                                 className="lg:col-span-5 alert alert-warning">
                                <span className="iconify mdi--alert-circle text-xl" aria-hidden="true"></span>
                                <Trans>Für {unresolvedItemCount} Artikel ist der Preis noch nicht verfügbar. Die Summe wird beim Bezahlen verbindlich berechnet.</Trans>
                            </div>
                        )}

                        {unresolvedItemCount === 0 && scopeItemCount > 0 && (
                            <div role="status" data-testid="cart-price-preliminary"
                                 className="lg:col-span-5 alert alert-info">
                                <span className="iconify mdi--information-outline text-xl" aria-hidden="true"></span>
                                <Trans>Die Lizenzpreise sind vorläufig. Die Summe wird beim Bezahlen verbindlich berechnet.</Trans>
                            </div>
                        )}

                        <div className="lg:col-span-3 space-y-6">
                            <CartItemList items={items} handleUpdateItem={handleUpdateItem} removeFromCart={removeFromCart}
                                           hasQuotes={hasQuotes} totalAmount={totalAmount} readOnly={paymentRecoveryPending}
                                           volumeLicensing={quoteToken === null ? volumeLicensing : undefined} discountAmount={effectiveCouponDiscount}
                                           netTotalAmount={netTotalAmount}/>
                            {couponEligible && <CouponInput key={couponScopeContext.validationContextKey}
                                                               state={couponState} disabled={paymentRecoveryPending}
                                                               displayedDiscount={effectiveCouponDiscount} />}
                        </div>

                        <div className="lg:col-span-2">
                                <form id="checkout-form" onSubmit={handleSubmit(onCheckout)}
                                      className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm sticky top-24" noValidate>
                                    <h2 className="font-bold text-xl mb-6 flex items-center gap-2">
                                        <span
                                            className="iconify mdi--card-account-details text-primary"></span> <Trans>Rechnungsadresse</Trans>
                                    </h2>

                                    {checkoutFieldErrors.length > 0 && (
                                        <div data-testid="checkout-error-summary"
                                             className="alert alert-error mb-6">
                                            <div>
                                                <p className="font-bold"><Trans>Bitte korrigiere die folgenden Angaben:</Trans></p>
                                                <ul className="list-disc pl-5 mt-1 space-y-1">
                                                    {checkoutFieldErrors.map(entry => (
                                                        <li key={entry.inputId}>
                                                            <a href={`#${entry.inputId}`} className="link"
                                                               onClick={(event) => {
                                                                   event.preventDefault();
                                                                   focusCheckoutField(entry.inputId);
                                                               }}>
                                                                {entry.label}: {entry.message}
                                                            </a>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        </div>
                                    )}

                                    {paymentRecoveryPending && (
                                        <div role="status"
                                             className="alert alert-info mb-6">
                                            <span className="iconify mdi--refresh text-xl"></span>
                                            <span>
                                                <Trans>Die Zahlung ist noch nicht als bezahlt bestätigt. Warenkorb und Checkout-Wiederherstellung bleiben erhalten.</Trans>
                                                {pendingOrderId && (
                                                    <Link to={`/checkout/return?order_id=${encodeURIComponent(pendingOrderId)}`}
                                                          className="link link-primary ml-1"><Trans>Zahlungsstatus prüfen</Trans></Link>
                                                )}
                                            </span>
                                        </div>
                                    )}

                                    <div className="space-y-4">
                                        <div className="form-control">
                                            <label className="label py-1" htmlFor="checkout-billing-name"><span
                                                className="label-text text-sm font-bold"><Trans>Vor- & Nachname</Trans></span></label>
                                            <input id="checkout-billing-name" type="text" required {...register('billing_name')} disabled={paymentRecoveryPending}
                                                   aria-invalid={errors.billing_name ? true : undefined} aria-describedby={errors.billing_name ? 'checkout-billing-name-error' : undefined}
                                                   className={`input input-bordered ${errors.billing_name ? 'input-error' : ''}`}/>
                                            {errors.billing_name && <p id="checkout-billing-name-error" role="alert" className="text-sm text-error mt-1">{errors.billing_name.message}</p>}
                                        </div>
                                        <div className="form-control">
                                            <label className="label py-1" htmlFor="checkout-billing-company"><span
                                                className="label-text text-sm font-bold"><Trans>Firma</Trans></span></label>
                                            <input id="checkout-billing-company" type="text" {...register('billing_company')} disabled={paymentRecoveryPending}
                                                   className="input input-bordered"/>
                                        </div>
                                        <div className="form-control">
                                            <label className="label py-1" htmlFor="checkout-billing-street"><span
                                                className="label-text text-sm font-bold"><Trans>Straße & Hausnummer</Trans></span></label>
                                            <input id="checkout-billing-street" type="text" required {...register('billing_street')} disabled={paymentRecoveryPending}
                                                   aria-invalid={errors.billing_street ? true : undefined} aria-describedby={errors.billing_street ? 'checkout-billing-street-error' : undefined}
                                                   className={`input input-bordered ${errors.billing_street ? 'input-error' : ''}`}/>
                                            {errors.billing_street && <p id="checkout-billing-street-error" role="alert" className="text-sm text-error mt-1">{errors.billing_street.message}</p>}
                                        </div>
                                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                            <div className="form-control sm:col-span-1">
                                                <label className="label py-1" htmlFor="checkout-billing-zip"><span
                                                    className="label-text text-sm font-bold"><Trans>PLZ</Trans></span></label>
                                                <input id="checkout-billing-zip" type="text" required {...register('billing_zip')} disabled={paymentRecoveryPending}
                                                       aria-invalid={errors.billing_zip ? true : undefined} aria-describedby={errors.billing_zip ? 'checkout-billing-zip-error' : undefined}
                                                       className={`input input-bordered ${errors.billing_zip ? 'input-error' : ''}`}/>
                                                {errors.billing_zip && <p id="checkout-billing-zip-error" role="alert" className="text-sm text-error mt-1">{errors.billing_zip.message}</p>}
                                            </div>
                                            <div className="form-control sm:col-span-2">
                                                <label className="label py-1" htmlFor="checkout-billing-city"><span
                                                    className="label-text text-sm font-bold"><Trans>Ort</Trans></span></label>
                                                <input id="checkout-billing-city" type="text" required {...register('billing_city')} disabled={paymentRecoveryPending}
                                                       aria-invalid={errors.billing_city ? true : undefined} aria-describedby={errors.billing_city ? 'checkout-billing-city-error' : undefined}
                                                       className={`input input-bordered ${errors.billing_city ? 'input-error' : ''}`}/>
                                                {errors.billing_city && <p id="checkout-billing-city-error" role="alert" className="text-sm text-error mt-1">{errors.billing_city.message}</p>}
                                            </div>
                                        </div>
                                        <div className="form-control">
                                            <label className="label py-1" htmlFor="checkout-billing-country"><span
                                                className="label-text text-sm font-bold opacity-50"><Trans>Land</Trans></span></label>
                                            <input id="checkout-billing-country" type="text" value={t`Österreich`} disabled
                                                   className="input input-bordered opacity-70"/>
                                        </div>
                                    </div>

                                    <div className="divider my-6"></div>

                                    {hasQuotes && (
                                        <div className="form-control mb-6">
                                            <label className="label py-1" htmlFor="checkout-quote-message"><span
                                                className="label-text text-sm font-bold text-primary"><Trans>Allgemeine Anmerkungen zum Angebot</Trans></span></label>
                                            <textarea id="checkout-quote-message" {...register('quote_message')} readOnly={paymentRecoveryPending}
                                                      className="textarea textarea-bordered h-20 w-full resize-none"
                                                      placeholder={t`Zusätzliche Infos für den Fotografen...`}></textarea>
                                        </div>
                                    )}

                                    {!hasQuotes && (
                                        <div className="form-control mb-6">
                                            <label className="label py-1"><span
                                                className="label-text text-sm font-bold"><Trans>Zahlungsart</Trans></span></label>
                                            <div
                                                className="flex flex-col gap-3 bg-base-200 p-4 rounded-box border border-base-300">
                                                <label className="cursor-pointer flex items-center gap-3" htmlFor="checkout-payment-mollie">
                                                    <input id="checkout-payment-mollie" type="radio" name="payment_method" value="mollie" required aria-label={t`Online-Zahlung`}
                                                           className="radio radio-primary"
                                                           checked={paymentMethod === 'mollie'}
                                                           disabled={paymentRecoveryPending}
                                                           onChange={() => handlePaymentMethodChange('mollie')}/>
                                                    <span className="font-bold flex items-center gap-2"><span
                                                        className="iconify mdi--credit-card"></span> <Trans>Online-Zahlung</Trans></span>
                                                </label>
                                                <p className="text-sm opacity-70 pl-8">
                                                    <Trans>Du wirst zur sicheren Zahlungsseite unseres Zahlungsdienstleisters weitergeleitet und kehrst danach hierher zurück.</Trans>
                                                </p>
                                                {paymentMethod === 'mollie' && mollieOptions.length > 1 && (
                                                    <fieldset className="pl-8">
                                                        <legend className="label-text text-sm font-bold mb-2"><Trans>Zahlungsart wählen</Trans></legend>
                                                        <div className="flex flex-col gap-2">
                                                            {mollieOptions.map(option => (
                                                                <label key={option.id} className="cursor-pointer flex items-start gap-3" htmlFor={`checkout-mollie-method-${option.id}`}>
                                                                    <input id={`checkout-mollie-method-${option.id}`} type="radio" name="mollie_method" value={option.id}
                                                                           className="radio radio-primary mt-0.5 shrink-0"
                                                                           checked={selectedMollieMethod === option.id}
                                                                           disabled={paymentRecoveryPending}
                                                                           onChange={() => setMollieMethod(option.id)}
                                                                           aria-label={option.label}/>
                                                                    <span className="text-sm leading-tight">
                                                                        <span className="font-bold block">{option.label}</span>
                                                                        <span className="opacity-70">{option.hint}</span>
                                                                    </span>
                                                                </label>
                                                            ))}
                                                        </div>
                                                    </fieldset>
                                                )}
                                                {(user?.roles?.includes(UserRole.CLIENT) || isPowerUser || isAdmin) && (
                                                    <label className="cursor-pointer flex items-center gap-3" htmlFor="checkout-payment-invoice">
                                                        <input id="checkout-payment-invoice" type="radio" name="payment_method" value="invoice" required aria-label={t`Kauf auf Rechnung`}
                                                               className="radio radio-primary"
                                                               checked={paymentMethod === 'invoice'}
                                                               disabled={paymentRecoveryPending}
                                                               onChange={() => handlePaymentMethodChange('invoice')}/>
                                                        <span className="font-bold flex items-center gap-2"><span
                                                            className="iconify mdi--receipt-text-outline"></span> <Trans>Kauf auf Rechnung</Trans></span>
                                                    </label>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {isFreeCheckout && (
                                         <div role="status" className="alert alert-success mb-6">
                                             <Trans>Der Rabatt macht diese Bestellung kostenlos. Eine Online-Zahlung ist nicht erforderlich.</Trans>
                                         </div>
                                     )}

                                    <div className="space-y-4 mb-8">
                                        <div>
                                            <label className="cursor-pointer flex items-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors" htmlFor="checkout-agb-accepted">
                                                <input id="checkout-agb-accepted" type="checkbox" required {...register('agb_accepted')} disabled={paymentRecoveryPending}
                                                       aria-invalid={errors.agb_accepted ? true : undefined} aria-describedby={errors.agb_accepted ? 'checkout-agb-accepted-error' : undefined}
                                                       className={`checkbox mt-0.5 shrink-0 ${errors.agb_accepted ? 'checkbox-error' : 'checkbox-primary'}`}/>
                                                <span className="label-text text-sm leading-tight">
                                                    <Trans>Ich akzeptiere die <a href="/license-terms" target="_blank" rel="noopener noreferrer"
                                                                          className="link link-primary">Allgemeinen Geschäftsbedingungen und Lizenzvereinbarungen</a>.</Trans>
                                                </span>
                                            </label>
                                            {errors.agb_accepted && <p id="checkout-agb-accepted-error" role="alert" className="text-sm text-error mt-1 pl-3">{errors.agb_accepted.message}</p>}
                                        </div>
                                        {!hasQuotes && (
                                            <div>
                                                <label className="cursor-pointer flex items-start gap-3 p-3 rounded-box hover:bg-base-300/50 transition-colors" htmlFor="checkout-withdrawal-waived">
                                                    <input id="checkout-withdrawal-waived" type="checkbox" required {...register('withdrawal_waived')} disabled={paymentRecoveryPending}
                                                           aria-invalid={errors.withdrawal_waived ? true : undefined} aria-describedby={errors.withdrawal_waived ? 'checkout-withdrawal-waived-error' : undefined}
                                                           className={`checkbox mt-0.5 shrink-0 ${errors.withdrawal_waived ? 'checkbox-error' : 'checkbox-primary'}`}/>
                                                    <span className="label-text text-sm leading-tight">
                                                        <Trans>Ich bin einverstanden, dass der Download meiner Fotos unmittelbar nach Zahlungsabschluss beginnt (sofortiger Download). Mir ist bekannt, dass mein Rücktritts- bzw. Widerrufsrecht damit vorzeitig erlischt.</Trans>
                                                    </span>
                                                </label>
                                                {errors.withdrawal_waived && <p id="checkout-withdrawal-waived-error" role="alert" className="text-sm text-error mt-1 pl-3">{errors.withdrawal_waived.message}</p>}
                                            </div>
                                        )}
                                    </div>

                                    {isImmediateOnlineCheckout && turnstileRequired && !turnstileSiteKey && (
                                        <div role="alert"
                                             className="alert alert-error mb-6">
                                            <span className="iconify mdi--alert-circle text-xl"></span>
                                            <span><Trans>Die Sicherheitsprüfung ist nicht konfiguriert. Bitte wende dich an den Support.</Trans></span>
                                        </div>
                                    )}

                                    {isImmediateOnlineCheckout && turnstileRequired && turnstileSiteKey && (
                                        <section aria-labelledby="checkout-turnstile-heading"
                                                 className="rounded-box border border-base-300 bg-base-200 p-4 mb-6 space-y-3">
                                            <h3 id="checkout-turnstile-heading" className="font-bold">
                                                <Trans>Sicherheitsprüfung</Trans>
                                            </h3>
                                            <p className="text-sm opacity-70">
                                                <Trans>Bestätige die einmalige Prüfung, um den Checkout fortzusetzen.</Trans>
                                            </p>
                                            <TurnstileWidget
                                                key={turnstileWidgetVersion}
                                                siteKey={turnstileSiteKey}
                                                userId={user?.id ?? ''}
                                                action="checkout"
                                                cData={`checkout-${(user?.id ?? '').slice(0, 23)}`}
                                                onSuccess={setTurnstileToken}
                                                onExpire={() => setTurnstileToken(null)}
                                                onError={() => {
                                                    setTurnstileToken(null);
                                                    showToast('error', t`Die Sicherheitsprüfung konnte nicht geladen werden. Bitte versuche es erneut.`);
                                                }}
                                            />
                                        </section>
                                    )}

                                    {/* KK-02: the payable label carries the amount; on small screens the
                                        sticky bar below carries this same submit (main button hidden <lg). */}
                                    {!isBelowLg && (
                                    <button
                                        type="submit"
                                        data-testid="checkout-submit"
                                        className="btn btn-primary w-full btn-lg"
                                        disabled={items.length === 0 || !user || isSubmitting || (isImmediateOnlineCheckout && turnstileRequired && (!turnstileSiteKey || !turnstileToken))}
                                    >
                                        {isSubmitting ? <span
                                            className="loading loading-spinner"></span> : paymentRecoveryPending ? <Trans>Zahlung erneut prüfen</Trans> : (hasQuotes ? <Trans>Unverbindlich anfragen</Trans> : isFreeCheckout ? <Trans>Kostenlos bestellen</Trans> : <Trans>Zahlungspflichtig bestellen · {formattedNetTotalAmount}</Trans>)}
                                    </button>
                                    )}
                                    {hasQuotes && !paymentRecoveryPending && (
                                        <p className="text-sm opacity-70 mt-3 text-center">
                                            <Trans>Es wird keine Zahlung abgebucht – der gesamte Warenkorb wird als unverbindliche Angebotsanfrage übermittelt.</Trans>
                                        </p>
                                    )}
                                </form>
                        </div>
                    </div>
                    {/* KK-02: on small screens the total + submit stay visible while the
                        long checkout form scrolls; the button submits via form="checkout-form".
                        Rendered only below lg (isBelowLg) — the in-form submit above takes
                        its place on wider viewports, so only one submit exists at a time. */}
                    {isBelowLg && (
                    <div data-testid="mobile-cart-sticky-bar"
                         className="fixed inset-x-0 bottom-0 z-40 border-t border-base-300 bg-base-100/95 px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.12)] backdrop-blur lg:hidden">
                        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
                            <div className="min-w-0">
                                <span className="block text-xs font-bold uppercase tracking-wide opacity-70">{hasQuotes ? <Trans>Unverbindliche Angebotsanfrage</Trans> : <Trans>Gesamtsumme</Trans>}</span>
                                <span className="font-mono text-lg font-bold text-primary" data-testid="mobile-cart-sticky-total">{hasQuotes ? <Trans>Keine Zahlung fällig</Trans> : formatMoney(netTotalAmount)}</span>
                            </div>
                            <button
                                type="submit"
                                form="checkout-form"
                                data-testid="checkout-submit-sticky"
                                className="btn btn-primary min-h-11 shrink-0"
                                disabled={items.length === 0 || !user || isSubmitting || (isImmediateOnlineCheckout && turnstileRequired && (!turnstileSiteKey || !turnstileToken))}
                            >
                                {isSubmitting ? <span
                                    className="loading loading-spinner"></span> : paymentRecoveryPending ? <Trans>Zahlung erneut prüfen</Trans> : (hasQuotes ? <Trans>Unverbindlich anfragen</Trans> : isFreeCheckout ? <Trans>Kostenlos bestellen</Trans> : <Trans>Zahlungspflichtig bestellen · {formattedNetTotalAmount}</Trans>)}
                            </button>
                        </div>
                    </div>
                    )}
                    </>
                )}
            </div>
        </PageLayout>
    );
}
