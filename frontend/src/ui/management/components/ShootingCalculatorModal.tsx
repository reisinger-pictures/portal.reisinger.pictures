import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useState} from 'react';
import {InvoiceDiscount, InvoiceItem} from '../../../api';
import {useLicenseTerms} from '../../../logic/useLicenseTerms';
import ModalShell from '../../components/ModalShell';
import {
    calculateB2CFlexPrice, calculateShootingPrice, ShootingDiscount,
    CENTS_PER_EURO, DEFAULT_OUTDOOR_IMAGES_PER_HOUR
} from '../../../logic/shootingCalculator';
import {formatEuro} from '../../../logic/formatCurrency';

interface ShootingCalculatorModalProps {
    isOpen: boolean;
    onClose: () => void;
    onAddPackage: (item: InvoiceItem, discount: InvoiceDiscount | null) => void;
}

/**
 * A calculator checkbox with a 44 px tap target around it.
 *
 * daisyUI's checkbox is 24 px across (`--size: calc(var(--size-selector) * 6)`,
 * measured in the built bundle), and 24 px is well below the 44 px a finger
 * needs to hit a control reliably. The visible box stays 24 px — the *target*
 * grows around it.
 *
 * The wrapper is 44 px wide and tall and centred on the box, and the negative
 * margin takes back exactly the space the wrapper adds (10 px on each side:
 * (44 − 24) / 2). So neither the checkbox nor the text next to it moves a
 * pixel; only the area that answers a tap grows.
 *
 * The wrapper sits inside the `label`, and a label activates the control it
 * wraps — so the whole 44 px answers the tap, not only the 24 px box.
 */
function CalculatorCheckbox({checked, onChange}: {checked: boolean; onChange: (checked: boolean) => void}) {
    return (
        <span className="inline-flex size-11 shrink-0 items-center justify-center -m-2.5">
            <input
                type="checkbox"
                className="checkbox checkbox-primary shrink-0"
                checked={checked}
                onChange={e => onChange(e.target.checked)}
            />
        </span>
    );
}

export default function ShootingCalculatorModal({isOpen, onClose, onAddPackage}: ShootingCalculatorModalProps) {
    const {terms} = useLicenseTerms();

    const [useStandard, setUseStandard] = useState(true);
    const calcMode = useStandard ? 'rp' : 'flex';

    // --- RP State ---
    const [calcDuration, setCalcDuration] = useState<number>(90);
    const [calcImages, setCalcImages] = useState<number>(15);
    const [calcIsFlatrate, setCalcIsFlatrate] = useState<boolean>(false);
    const [calcIsOutdoor, setCalcIsOutdoor] = useState<boolean>(false);
    const [calcIsReorder, setCalcIsReorder] = useState<boolean>(false);
    const [calcDiscount, setCalcDiscount] = useState<ShootingDiscount>('0');

    // --- SRP (B2C) State ---
    const [srpType, setSrpType] = useState<'portrait' | 'couple' | 'nude'>('portrait');
    const [srpSetup, setSrpSetup] = useState<'outdoor' | 'outdoor_flash' | 'indoor'>('outdoor');
    const [srpExtra, setSrpExtra] = useState<number>(0);
    const [srpPrivate, setSrpPrivate] = useState<boolean>(false);

    if (!isOpen) return null;

    let packagePriceEuro = 0;
    let finalPriceEuro = 0;
    let discountAbsolute = 0;

        if (calcMode === 'flex') {
        const res = calculateB2CFlexPrice({
            type: srpType,
            setup: srpSetup,
            extraImages: srpExtra,
            isFullyPrivate: srpPrivate,
            // The API serves cents; this calculator works in euros.
            srp_base_price: terms?.srp_base_price ? Number(terms.srp_base_price) / CENTS_PER_EURO : undefined,
            srp_setup_fee: terms?.srp_setup_fee ? Number(terms.srp_setup_fee) / CENTS_PER_EURO : undefined,
            srp_privacy_fee: terms?.srp_privacy_fee ? Number(terms.srp_privacy_fee) / CENTS_PER_EURO : undefined,
            srp_extra_image_fee: terms?.srp_extra_image_fee ? Number(terms.srp_extra_image_fee) / CENTS_PER_EURO : undefined,
        });
        packagePriceEuro = res.packagePrice;
        finalPriceEuro = res.finalPrice;
        discountAbsolute = res.discountAbsolute;
    } else {
        const res = calculateShootingPrice({
            // Handed over as the cents the API serves: the studio calculator
            // computes in cents and hands cents back.
            calc_base_price: terms?.calc_base_price,
            calc_hourly_rate: terms?.calc_hourly_rate,
            calc_images_per_hour: terms?.calc_images_per_hour,
            calc_outdoor_images_per_hour: terms?.calc_outdoor_images_per_hour,
            calc_flatrate_multiplier: terms?.calc_flatrate_multiplier,
            duration: calcDuration,
            images: calcImages,
            isOutdoor: calcIsOutdoor,
            flatrate: calcIsFlatrate,
            isReorder: calcIsReorder,
            discount: calcDiscount,
        });
        // The euro boundary of this dialog, in one place: the calculator
        // reasons in cents, while `formatEuro` and the invoice line below both
        // take euros. Two calculators, one explicit conversion each.
        packagePriceEuro = res.packagePrice / CENTS_PER_EURO;
        finalPriceEuro = res.finalPrice / CENTS_PER_EURO;
        discountAbsolute = res.discountAbsolute / CENTS_PER_EURO;
    }

    // Plain values, hoisted out of the JSX: `<Trans>` takes a variable as its
    // placeholder, not a member access or a call (`lingui/no-expression-in-message`).
    const outdoorImagesPerHour = terms?.calc_outdoor_images_per_hour || DEFAULT_OUTDOOR_IMAGES_PER_HOUR;
    const reportageSurchargePercent = Math.round((parseFloat(terms?.calc_flatrate_multiplier || '1.2') - 1) * 100);

    const handleCalculate = () => {
        let desc: string;
        let notes: string;

    if (calcMode === 'flex') {
            const types = {portrait: t`Portrait`, couple: t`Pärchen`, nude: t`Akt & Boudoir`};
            const setups = {outdoor: t`Outdoor (Natur)`, outdoor_flash: t`Mobiles Blitz-Setup`, indoor: t`Fotostudio`};
            desc = `B2C Flex-Shooting (${types[srpType]})`;
            notes = `${t`Setup:`} ${setups[srpSetup]} | ${t`Zusätzliche Bilder:`} ${srpExtra} | ${t`Online-Verbot:`} ${srpPrivate ? t`Ja` : t`Nein`}`;
        } else {
            const baseDesc = calcIsFlatrate ? 'Reportage / Flatrate-Shooting' : 'Individuelles Shooting-Paket';
            desc = calcIsReorder ? `${baseDesc} (Nachbestellung)` : baseDesc;
            notes = `${calcIsOutdoor ? 'Outdoor' : 'Indoor'} | Dauer: ${calcDuration} Minuten | Inkludierte Bilder: ${calcImages} Stück.`;
        }

        const newItem: InvoiceItem = {type: 'item', description: desc, notes: notes, qty: 1, price: finalPriceEuro};
        let newDiscount: InvoiceDiscount | null = null;

        if (calcMode === 'rp' && calcDiscount !== '0') {
            const dName = calcDiscount === '33' ? 'Studentenrabatt (unter 26 Jahre)' : 'Special Deal OGs (~50%)';
            const dNotes = calcDiscount === '33' ? 'Rabatt für Studierende und Auszubildende (unter 26 Jahre).' : 'Partnerrabatt für langjährige Kunden.';
            newDiscount = {type: 'discount_fixed', description: dName, notes: dNotes, price: discountAbsolute};
            newItem.price = packagePriceEuro;
        }

        onAddPackage(newItem, newDiscount);
        onClose();
    };

    // No <form> on purpose: the inputs live inside a daisyUI `tabs` block and
    // "Berechnen & Hinzufügen" is a plain onClick button. Wrapping them in a
    // form (ModalShell's `onFormSubmit`) would make Enter inside a text/number
    // input submit the dialog, which is a behaviour change, not a migration.
    return (
        <ModalShell
            title={calcMode === 'flex' ? <Trans>Flex Tarif Rechner</Trans> : <Trans>Standard Tarif Rechner</Trans>}
            icon="mdi--calculator"
            onClose={onClose}
            boxClassName="max-w-lg"
            footer={
                <div className="form-actions mt-6">
                    <button type="button" className="btn btn-ghost" onClick={onClose}><Trans>Abbrechen</Trans></button>
                    <button type="button" className="btn btn-primary px-6" onClick={handleCalculate}><Trans>Berechnen &
                        Hinzufügen</Trans>
                    </button>
                </div>
            }
        >

                <div className="tabs tabs-lift">
                    <input type="radio" name="calc_tabs" className="tab" aria-label={t`Flex Tarif`}
                           checked={!useStandard} onChange={() => setUseStandard(false)} />
                    <div className="tab-content bg-base-100 border-base-300 p-4">
                        <div className="grid grid-cols-1 gap-4">
                            <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <label className="label font-bold text-sm mb-1"><Trans>Bereich</Trans></label>
                                <select className="select select-bordered w-full" value={srpType} onChange={e => {
                                    setSrpType(e.target.value as 'portrait' | 'couple' | 'nude');
                                    if (e.target.value !== 'nude') setSrpPrivate(false);
                                }}>
                                    <option value="portrait"><Trans>Portrait</Trans></option>
                                    <option value="couple"><Trans>Pärchen</Trans></option>
                                    <option value="nude"><Trans>Akt & Boudoir</Trans></option>
                                </select>
                            </div>
                            <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <label className="label font-bold text-sm mb-1">Setup</label>
                                <select className="select select-bordered w-full" value={srpSetup}
                                        onChange={e => setSrpSetup(e.target.value as 'outdoor' | 'outdoor_flash' | 'indoor')}>
                                    <option value="outdoor"><Trans>Outdoor (Natur)</Trans></option>
                                    <option value="outdoor_flash"><Trans>Mobiles Blitz-Setup (+50€)</Trans></option>
                                    <option value="indoor"><Trans>Fotostudio (+50€)</Trans></option>
                                </select>
                            </div>
                            <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <div className="label">
                                    <span className="label-text font-bold"><Trans>Zusätzliche Bilder</Trans></span>
                                    <span className="label-text-alt font-mono">{srpExtra} Stk.</span>
                                </div>
                                <input type="range" min="0" max="50" step="1" className="range range-primary w-full"
                                       value={srpExtra} onChange={e => setSrpExtra(parseInt(e.target.value) || 0)}/>
                            </div>
                            {srpType === 'nude' && (
                                <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                    <label className="cursor-pointer label justify-start gap-4 m-0 rounded-box hover:bg-base-300/50 transition-colors">
                                        <CalculatorCheckbox checked={srpPrivate} onChange={setSrpPrivate}/>
                                        <div>
                                            <span className="label-text font-bold block"><Trans>Online-Verbot (Privacy Fee)</Trans></span>
                                            <span className="label-text-alt opacity-70 block mt-1 leading-tight text-wrap"><Trans>Absolutes Veröffentlichungsverbot (+200€)</Trans></span>
                                        </div>
                                    </label>
                                </div>
                            )}
                        </div>
                    </div>

                    <input type="radio" name="calc_tabs" className="tab" aria-label={t`Standard Tarif`}
                           checked={useStandard} onChange={() => setUseStandard(true)} />
                    <div className="tab-content bg-base-100 border-base-300 p-4">
                        <div className="grid grid-cols-1 gap-4">
                            <div
                                className="grid grid-cols-2 gap-4 bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <div className="form-control">
                                    <label className="label font-bold text-sm mb-1"><span className="label-text font-bold"><Trans>Dauer (Min.)</Trans></span></label>
                                    <input type="number" step="15" className="input input-bordered font-mono"
                                           value={calcDuration}
                                           onChange={e => setCalcDuration(parseInt(e.target.value) || 0)}/>
                                </div>
                                <div className="form-control">
                                    <label className="label font-bold text-sm mb-1"><span className="label-text font-bold">Inkl. Bilder</span></label>
                                    <input type="number" min="0" step="1" className="input input-bordered font-mono" value={calcImages}
                                           onChange={e => setCalcImages(parseInt(e.target.value) || 0)}/>
                                </div>
                            </div>
                            <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <label className="cursor-pointer label justify-start gap-4 m-0 rounded-box hover:bg-base-300/50 transition-colors">
                                    <CalculatorCheckbox checked={calcIsOutdoor} onChange={setCalcIsOutdoor}/>
                                    <span className="label-text font-bold"><Trans>Outdoor-Shooting (Bilder/Std.: {outdoorImagesPerHour})</Trans></span>
                                </label>
                            </div>
                            <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <label className="cursor-pointer label justify-start gap-4 m-0 rounded-box hover:bg-base-300/50 transition-colors">
                                    <CalculatorCheckbox checked={calcIsFlatrate} onChange={setCalcIsFlatrate}/>
                                    <span className="label-text font-bold"><Trans>Reportage-Paket (+{reportageSurchargePercent}% Aufschlag)</Trans></span>
                                </label>
                            </div>
                            <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <label className="cursor-pointer label justify-start gap-4 m-0 rounded-box hover:bg-base-300/50 transition-colors">
                                    <CalculatorCheckbox checked={calcIsReorder} onChange={setCalcIsReorder}/>
                                    <span className="label-text font-bold"><Trans>Nachbestellung (keine Setup-Gebühr)</Trans></span>
                                </label>
                            </div>
                            <div className="form-control bg-base-100 p-3 rounded-box border border-base-300 shadow-sm">
                                <label className="label font-bold text-sm mb-1"><Trans>Rabatt-Stufe</Trans></label>
                                <select className="select select-bordered w-full" value={calcDiscount}
                                        onChange={e => setCalcDiscount(e.target.value as ShootingDiscount)}>
                                    <option value="0"><Trans>Kein Rabatt (0%)</Trans></option>
                                    <option value="33"><Trans>Studentenrabatt (33%)</Trans></option>
                                    <option value="50"><Trans>Special Deal OGs (50%)</Trans></option>
                                </select>
                            </div>
                        </div>
                    </div>
                </div>

                <div
                    className="bg-primary/5 p-4 rounded-box mt-8 border border-primary/20 flex justify-between items-center">
                    <span className="font-bold text-lg text-base-content">Wert:</span>
                    <div className="text-right">
                        {calcMode === 'rp' && calcDiscount !== '0' && <div
                            className="text-sm font-mono line-through opacity-50">{formatEuro(packagePriceEuro)}</div>}
                        <div className="text-2xl font-mono font-bold text-primary">{formatEuro(finalPriceEuro)}</div>
                    </div>
                </div>
        </ModalShell>
    );
}