import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Product } from '../../../api';
import ModalDialogShell from '../../components/ModalDialogShell';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';

// PR-04/PR-05: the value is typed as German text (comma decimal, thousands
// dot) and parsed digit-wise into whole cents — for `discount_percent` the
// stored unit is percent-hundredths, which the same German decimal yields.
// The percent bound (max 100) is enforced here at the field, not by an
// English server error after saving.
const createProductSchema = () => z.object({
    type: z.enum(['item', 'discount_fixed', 'discount_percent']),
    name: z.string().min(1, t`Name ist erforderlich`),
    description: z.string().optional(),
    price: z
        .string()
        .refine((raw) => parseGermanEuroCents(raw) !== null, {
            message: t`Bitte einen gültigen Wert eingeben (z. B. 12,50)`,
        }),
}).superRefine((val, ctx) => {
    const parsed = parseGermanEuroCents(val.price);
    if (parsed === null || parsed < 0) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['price'],
            message: t`Wert muss positiv sein`,
        });
    } else if (val.type === 'discount_percent' && parsed > 10000) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['price'],
            message: t`Prozent darf maximal 100 sein`,
        });
    }
});

type ProductFormValues = z.infer<ReturnType<typeof createProductSchema>>;

interface Props {
    isOpen: boolean;
    onClose: () => void;
    editingProduct?: Product | null;
    onSave: (data: Partial<Product>) => Promise<void>;
}

// Renamed on destructuring, see TextSnippetModal: the record is `product`, and
// the shell's delete button follows `onDelete` (D-20), which this dialog does
// not pass.
export default function ProductModal({ isOpen, onClose, editingProduct: product, onSave }: Props) {
    "use no memo";
    const productSchema = createProductSchema();
    const { register, handleSubmit, reset, control, formState: { errors, isSubmitting, isDirty } } = useForm<ProductFormValues>({
        resolver: zodResolver(productSchema)
    });
    const watchType = useWatch({ control, name: 'type' });

    useEffect(() => {
        if (isOpen) {
            reset({
                type: product?.type || 'item',
                name: product?.name || '',
                description: product?.description || '',
                // Stored cents (or percent-hundredths) read back as German text.
                price: product ? formatGermanEuroInput(product.price) : ''
            });
        }
    }, [isOpen, product, reset]);

    const onSubmit = async (data: ProductFormValues) => {
        try {
            await onSave({ ...data, price: parseGermanEuroCents(data.price) ?? 0 });
            onClose();
        } catch {
            // The parent reports the API error; keep the entered values and modal open.
            return;
        }
    };

    if (!isOpen) return null;

    return (
        <ModalDialogShell
            title={product ? <Trans>Katalog-Eintrag bearbeiten</Trans> : <Trans>Neuen Eintrag anlegen</Trans>}
            icon="mdi--package-variant-closed"
            onClose={onClose}
            isDirty={isDirty}
            // No delete action for an existing entry, so no `onDelete` and the
            // shell renders no delete button. The edit session is `product`, an
            // unrelated value. See TextSnippetModal.
            isSubmitting={isSubmitting}
            onSubmit={handleSubmit(onSubmit)}
            noValidate
            scrollableBody
            className="z-50"
        >
                {/* The two-column grid used to sit on the <form> itself. The
                    shell owns the form and leaves it unclassed, so the grid
                    moves onto a wrapper around the fields; the two columns and
                    the field order are unchanged. The submit row leaves the grid
                    entirely and is rendered by the shared footer. */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="form-control">
                        <label htmlFor="product-type" className="label"><span className="label-text font-bold"><Trans>Typ</Trans></span></label>
                        <select id="product-type" required {...register('type')} className="select select-bordered">
                            <option value="item"><Trans>Leistung / Produkt</Trans></option>
                            <option value="discount_fixed"><Trans>Rabatt (Fixbetrag in €)</Trans></option>
                            <option value="discount_percent"><Trans>Rabatt (Prozentual in %)</Trans></option>
                        </select>
                    </div>
                    <div className="form-control">
                        <label htmlFor="product-name" className="label"><span className="label-text font-bold"><Trans>Titel / Name</Trans></span></label>
                        <input
                            id="product-name"
                            required
                            type="text"
                            {...register('name')}
                            aria-invalid={errors.name ? true : undefined}
                            aria-describedby={errors.name ? 'product-name-error' : undefined}
                            className={`input input-bordered ${errors.name ? 'input-error' : ''}`}
                        />
                        {errors.name && <span id="product-name-error" role="alert" className="text-error text-xs mt-1">{errors.name.message}</span>}
                    </div>
                    <div className="form-control">
                        <label htmlFor="product-description" className="label"><span className="label-text font-bold"><Trans>Zusatzbeschreibung</Trans></span></label>
                        <input id="product-description" type="text" {...register('description')} className="input input-bordered" />
                    </div>
                    <div className="form-control">
                        <label htmlFor="product-price" className="label">
                            <span className="label-text font-bold">
                                {watchType === 'discount_percent'
                                    ? <Trans>Rabatt in Prozent</Trans>
                                    : watchType === 'discount_fixed'
                                        ? <Trans>Rabattbetrag (brutto)</Trans>
                                        : <Trans>Standard-Wert (brutto)</Trans>}
                            </span>
                        </label>
                        <input
                            id="product-price"
                            required
                            type="text"
                            inputMode="decimal"
                            {...register('price')}
                            aria-invalid={errors.price ? true : undefined}
                            aria-describedby={errors.price ? 'product-price-error' : 'product-price-hint'}
                            className={`input input-bordered font-mono ${errors.price ? 'input-error' : ''}`}
                            placeholder={watchType === 'discount_percent' ? t`z.B. 12,50 %` : t`z.B. 12,50 €`}
                        />
                        <span id="product-price-hint" className="text-xs opacity-60 mt-1">
                            {watchType === 'discount_percent'
                                ? <Trans>Prozentualer Rabatt in % (max. 100)</Trans>
                                : <Trans>Betrag in € (brutto)</Trans>}
                        </span>
                        {errors.price && <span id="product-price-error" role="alert" className="text-error text-xs mt-1">{errors.price.message}</span>}
                    </div>
                </div>
        </ModalDialogShell>
    );
}
