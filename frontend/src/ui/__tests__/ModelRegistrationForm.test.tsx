import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import { RegistrationForm } from '../ModelRegistrationView';
import { MAX_PERSONS_PER_REGISTRATION, type ModelRegistrationCheck } from '../../logic/modelRegistration';

const catalog: ModelRegistrationCheck = {
    brand: 'rp',
    status: 'open',
    email: 'manager@example.com',
    person_count: 0,
    expires_at: null,
    catalog_version: 'v1',
    categories: [
        { key: 'portrait', label: 'Portrait', description: '', requires_age_proof: false },
        { key: 'bikini', label: 'Bikini', description: '', requires_age_proof: true },
    ],
    sections: {
        basisdaten: {
            key: 'basisdaten',
            label: 'Basisdaten',
            questions: [
                { key: 'first_name', label: 'Vorname', type: 'text', required: true, scope: 'person' },
                { key: 'email', label: 'E-Mail', type: 'email', required: true, scope: 'person' },
                { key: 'birthdate', label: 'Geburtsdatum', type: 'date', required: false, scope: 'person' },
                { key: 'experience_bikini', label: 'Erfahrung: Bikini', type: 'select', required: false, scope: 'person', options: ['keine', 'Anfänger'] },
                { key: 'preferred_contact', label: 'Bevorzugter Kontaktweg', type: 'multiselect', required: false, scope: 'person', options: ['E-Mail', 'Telefon'] },
            ],
        },
        einwilligungen: {
            key: 'einwilligungen',
            label: 'Einwilligungen',
            questions: [
                { key: 'age_proof', label: 'Altersnachweis', type: 'file', required: true, scope: 'person', visible_if: [{ type: 'requires_age_proof' }] },
                { key: 'consent_privacy', label: 'DSGVO', type: 'checkbox', required: true, scope: 'person' },
                { key: 'consent_all_persons', label: 'Alle Personen einverstanden', type: 'checkbox', required: true, scope: 'person', visible_if: [{ type: 'is_manager' }] },
                { key: 'guardian_name', label: 'Vollständiger Name eines Erziehungsberechtigten', type: 'text', required: true, scope: 'person', visible_if: [{ type: 'is_minor' }] },
                { key: 'guardian_email', label: 'E-Mail eines Erziehungsberechtigten', type: 'email', required: true, scope: 'person', visible_if: [{ type: 'is_minor' }] },
                { key: 'guardian_consent', label: 'Einwilligung eines Erziehungsberechtigten', type: 'checkbox', required: true, scope: 'person', visible_if: [{ type: 'is_minor' }] },
            ],
        },
        sonstiges: {
            key: 'sonstiges',
            label: 'Sonstiges',
            questions: [
                { key: 'act_notes', label: 'Anmerkungen zum Act', type: 'textarea', required: false, scope: 'act' },
            ],
        },
    },
};

// Budget: the person-count tests are structurally the heaviest in the suite and
// their cost is inherent to what they assert, not incidental. Reaching
// MAX_PERSONS_PER_REGISTRATION (10) means 9 sequential "add person" clicks, each
// re-rendering every existing person block (8 questions + photo upload each) —
// O(n^2) renders, on top of per-keystroke `userEvent` work. Measured: 0.76s on an
// idle machine, 5.03s in the full parallel suite and 5.67s isolated while the
// host was at load average 27. 15000 ms is 2.6x the worst observed run, so a
// real regression (an extra network round-trip, a lost await) still trips it.
describe('RegistrationForm person state', () => {
    const submit = vi.fn();

    const renderForm = (props: {
        submit: typeof submit;
        onSubmitted?: (result: { success: true; act_id: string; person_count: number }) => void;
        onFatalError?: (message: string) => void;
    }) => renderWithProviders(
        <RegistrationForm
            catalog={catalog}
            submit={props.submit}
            onSubmitted={props.onSubmitted ?? vi.fn()}
            onFatalError={props.onFatalError ?? vi.fn()}
        />,
    );

    beforeEach(() => {
        vi.clearAllMocks();
        submit.mockResolvedValue({ success: true, act_id: 'a1', person_count: 1 });
    });

    it('renders one person block initially', () => {
        renderForm({ submit });
        expect(screen.getByTestId('model-person-0')).toBeInTheDocument();
        expect(screen.queryByTestId('model-person-1')).not.toBeInTheDocument();
    });

    // MD-05: the readiness slider announces its German step label, and field
    // errors are linked to their control. MD-04: a failed submit focuses the
    // first invalid field and a dirty form is protected on unload.
    it('announces slider steps, links errors, focuses the first invalid field and guards unload (MD-04/MD-05)', async () => {
        const user = userEvent.setup();
        renderForm({ submit });

        const slider = screen.getByLabelText('Erfahrung: Bikini');
        const badge = screen.getByTestId('scale-value-experience_bikini');
        expect(badge.textContent?.trim()).not.toBe('');
        expect(slider).toHaveAttribute('aria-valuetext', badge.textContent?.trim());

        await user.click(screen.getByRole('button', { name: /Registrierung absenden/ }));

        const firstName = await screen.findByLabelText('Vorname');
        await vi.waitFor(() => {
            expect(firstName).toHaveAttribute('aria-invalid', 'true');
        });
        const describedBy = firstName.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(describedBy as string)?.textContent?.trim()).not.toBe('');
        expect(document.activeElement).toBe(firstName);

        await user.type(firstName, 'Anna');
        const unload = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(unload);
        expect(unload.defaultPrevented).toBe(true);
    });

    // MD-03: the primary mobile controls of the act entry (act size, add
    // person, photo row's per-photo actions) are 44px touch targets.
    it('exposes act-size and photo controls as 44px touch targets (MD-03)', () => {
        renderForm({ submit });

        const single = screen.getByRole('radio', { name: 'Eine Person' });
        const multiple = screen.getByRole('radio', { name: 'Mehrere Personen' });
        for (const control of [single, multiple]) {
            expect(control.closest('label')).toHaveClass('min-h-11');
        }
        expect(screen.getByTestId('add-person')).toHaveClass('min-h-11');

        const input = screen.getByTestId('model-photos').querySelector('input[type="file"]') as HTMLInputElement;
        fireEvent.change(input, {
            target: { files: [new File(['x'], 'foto.jpg', { type: 'image/jpeg' })] },
        });

        const field = (label: string) => screen.getByLabelText(label);
        for (const label of ['Foto 1 nach oben', 'Foto 1 nach unten', 'Sichtbarkeit für Foto 1', 'Foto 1 entfernen']) {
            expect(field(label)).toHaveClass('min-h-11');
        }
        expect(screen.getByRole('radio', { name: 'Foto 1 als Hauptbild' }).closest('label')).toHaveClass('min-h-11');
    });

    it('adds and removes person blocks', async () => {
        const user = userEvent.setup();
        renderForm({ submit });
        await user.click(screen.getByTestId('add-person'));
        expect(screen.getByTestId('model-person-1')).toBeInTheDocument();

        const removeButtons = screen.getAllByRole('button', { name: /entfernen/i });
        await user.click(removeButtons[1]);
        expect(screen.queryByTestId('model-person-1')).not.toBeInTheDocument();
        expect(screen.getByTestId('model-person-0')).toBeInTheDocument();
    });

    it('hides the remove action when only one person remains', () => {
        renderForm({ submit });
        expect(screen.queryByRole('button', { name: /entfernen/i })).not.toBeInTheDocument();
    });

    it('stops at the person limit and prevents an over-limit append', async () => {
        const user = userEvent.setup();
        renderForm({ submit });
        const addButton = screen.getByTestId('add-person');

        for (let index = 1; index < MAX_PERSONS_PER_REGISTRATION; index += 1) {
            await user.click(addButton);
        }

        expect(screen.getAllByTestId(/^model-person-\d+$/)).toHaveLength(MAX_PERSONS_PER_REGISTRATION);
        expect(addButton).toBeDisabled();
        expect(screen.getByRole('status')).toHaveTextContent(
            `Maximal ${MAX_PERSONS_PER_REGISTRATION} Personen pro Registrierung.`,
        );

        await user.click(addButton);
        expect(screen.getAllByTestId(/^model-person-\d+$/)).toHaveLength(MAX_PERSONS_PER_REGISTRATION);
    });

    it('resets a full act and reopens multi-person entry', async () => {
        const user = userEvent.setup();
        renderForm({ submit });
        const addButton = screen.getByTestId('add-person');

        for (let index = 1; index < MAX_PERSONS_PER_REGISTRATION; index += 1) {
            await user.click(addButton);
        }
        expect(addButton).toBeDisabled();

        await user.click(screen.getByRole('radio', { name: 'Eine Person' }));
        expect(screen.getAllByTestId(/^model-person-\d+$/)).toHaveLength(1);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(addButton).not.toBeDisabled();

        await user.click(screen.getByRole('radio', { name: 'Mehrere Personen' }));
        expect(screen.getAllByTestId(/^model-person-\d+$/)).toHaveLength(2);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('shows the manager consent only for the manager person and hides the radio for a single person', async () => {
        const user = userEvent.setup();
        renderForm({ submit });

        // Single person: no manager radio (implicit manager).
        expect(screen.queryByLabelText('Managerperson')).not.toBeInTheDocument();

        await user.click(screen.getByTestId('add-person'));

        // Person 0 is the manager by default.
        expect(screen.getAllByText('Alle Personen einverstanden')).toHaveLength(1);

        const managerRadios = screen.getAllByLabelText('Managerperson');
        await user.click(managerRadios[1]);
        expect(screen.getAllByText('Alle Personen einverstanden')).toHaveLength(1);
    });

    it('shows the computed age next to the birthdate', () => {
        renderForm({ submit });
        fireEvent.change(screen.getByLabelText('Geburtsdatum'), { target: { value: '2000-01-01' } });
        expect(screen.getByTestId('birthdate-age')).toHaveTextContent(/\d+ Jahre/);
    });

    // #473: a minor's birthdate reveals the required guardian consent
    // fields; an adult birthdate hides them again.
    it('shows required guardian fields only for minors and submits them (#473)', async () => {
        const user = userEvent.setup();
        renderForm({ submit });
        const year = new Date().getFullYear();

        expect(screen.queryByLabelText('Vollständiger Name eines Erziehungsberechtigten')).not.toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('Geburtsdatum'), { target: { value: `${year - 16}-01-01` } });

        const guardianName = screen.getByLabelText('Vollständiger Name eines Erziehungsberechtigten');
        const guardianEmail = screen.getByLabelText('E-Mail eines Erziehungsberechtigten');
        const guardianConsent = screen.getByLabelText('Einwilligung eines Erziehungsberechtigten');
        expect(guardianName).toBeRequired();
        expect(guardianEmail).toBeRequired();
        expect(guardianConsent).toBeRequired();

        await user.type(guardianName, 'Elternteil Beispiel');
        await user.type(guardianEmail, 'eltern@example.com');
        await user.click(guardianConsent);

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(submit).toHaveBeenCalledTimes(1);
        const values = submit.mock.calls[0][0];
        expect(values.persons[0].answers.guardian_name).toBe('Elternteil Beispiel');
        expect(values.persons[0].answers.guardian_email).toBe('eltern@example.com');
        expect(values.persons[0].answers.guardian_consent).toBe(true);

        fireEvent.change(screen.getByLabelText('Geburtsdatum'), { target: { value: `${year - 30}-01-01` } });
        expect(screen.queryByLabelText('Vollständiger Name eines Erziehungsberechtigten')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('E-Mail eines Erziehungsberechtigten')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Einwilligung eines Erziehungsberechtigten')).not.toBeInTheDocument();
    });

    it('caps photo uploads at five per person', () => {
        renderForm({ submit });
        const input = screen.getByTestId('model-photos').querySelector('input[type="file"]') as HTMLInputElement;
        const files = Array.from({ length: 5 }, (_, i) => new File(['x'], `foto-${i}.jpg`, { type: 'image/jpeg' }));
        fireEvent.change(input, { target: { files } });

        // MD-10: each row's visibility select is distinguishable by photo.
        expect(screen.getAllByLabelText(/Sichtbarkeit für Foto/)).toHaveLength(5);
        expect(input).toBeDisabled();
    });

    it('names the skipped files when more photos than the cap are selected at once (MD-01)', () => {
        renderForm({ submit });
        const input = screen.getByTestId('model-photos').querySelector('input[type="file"]') as HTMLInputElement;
        const files = Array.from({ length: 7 }, (_, i) => new File(['x'], `foto-${i}.jpg`, { type: 'image/jpeg' }));
        fireEvent.change(input, { target: { files } });

        expect(screen.getAllByLabelText(/Sichtbarkeit für Foto/)).toHaveLength(5);
        const notice = screen.getByTestId('model-photos-skipped');
        expect(notice).toHaveTextContent('Nur 5 weitere Fotos übernommen — maximal 5 pro Person.');
        expect(notice).toHaveTextContent('Nicht übernommen:');
        expect(notice).toHaveTextContent('foto-5.jpg');
        expect(notice).toHaveTextContent('foto-6.jpg');
        expect(notice).not.toHaveTextContent('foto-0.jpg');
    });

    // MD-02: the native photo picker (the mobile-primary path) must run the
    // same type/size guard as the drop zone and report rejections inline —
    // a HEIC file or an oversize file must never reach submit as a bare 422.
    it('rejects HEIC and oversize photos inline at the picker and keeps the valid ones (MD-02)', () => {
        renderForm({ submit });
        const input = screen.getByTestId('model-photos').querySelector('input[type="file"]') as HTMLInputElement;
        const files = [
            new File(['x'], 'ok.jpg', { type: 'image/jpeg' }),
            new File(['x'], 'IMG_0001.heic', { type: 'image/heic' }),
            new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'riesig.png', { type: 'image/png' }),
        ];
        fireEvent.change(input, { target: { files } });

        expect(screen.getAllByLabelText(/Sichtbarkeit für Foto/)).toHaveLength(1);
        const notice = screen.getByTestId('model-photos-rejected');
        expect(notice).toHaveTextContent('IMG_0001.heic');
        expect(notice).toHaveTextContent('HEIC');
        expect(notice).toHaveTextContent('riesig.png');
        expect(notice).toHaveTextContent('zu groß');
        expect(notice).not.toHaveTextContent('ok.jpg');
        // The Fotos heading is a real label for the picker now (MD-02).
        expect(screen.getByLabelText('Fotos')).toBe(input);
    });

    // MD-02: the registration age-proof picker rejects inline instead of
    // accepting the file into the form and failing only at submit.
    it('rejects a HEIC age proof inline and accepts a valid file afterwards (MD-02)', async () => {
        renderForm({ submit });
        fireEvent.change(screen.getByLabelText('Erfahrung: Bikini'), { target: { value: '1' } });
        const input = await screen.findByLabelText('Altersnachweis');

        fireEvent.change(input, {
            target: { files: [new File(['x'], 'ausweis.heic', { type: 'image/heic' })] },
        });

        const error = screen.getByTestId('model-age-proof-file-error');
        expect(error).toHaveTextContent('HEIC');
        expect(screen.queryByText('ausweis.heic')).not.toBeInTheDocument();

        fireEvent.change(input, {
            target: { files: [new File(['x'], 'ausweis.jpg', { type: 'image/jpeg' })] },
        });

        expect(screen.queryByTestId('model-age-proof-file-error')).not.toBeInTheDocument();
        expect(screen.getByText('ausweis.jpg')).toBeInTheDocument();
    });

    it('renders the act notes only for a multi-person act', async () => {
        const user = userEvent.setup();
        renderForm({ submit });
        expect(screen.queryByLabelText('Anmerkungen zum Act')).not.toBeInTheDocument();
        await user.click(screen.getByTestId('add-person'));
        expect(screen.getByLabelText('Anmerkungen zum Act')).toBeInTheDocument();
    });

    it('reveals the age proof upload once a protected category is selected', async () => {
        renderForm({ submit });

        expect(screen.queryByLabelText('Altersnachweis')).not.toBeInTheDocument();

        // Experience renders as a slider now; index 1 = "Anfänger".
        fireEvent.change(screen.getByLabelText('Erfahrung: Bikini'), { target: { value: '1' } });

        expect(await screen.findByLabelText('Altersnachweis')).toBeInTheDocument();
    });

    it('submits the collected values with the manager index', async () => {
        const user = userEvent.setup();
        const onSubmitted = vi.fn();
        renderForm({ submit, onSubmitted });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(submit).toHaveBeenCalledTimes(1);
        const values = submit.mock.calls[0][0];
        expect(values.manager_index).toBe(0);
        expect(values.persons).toHaveLength(1);
        expect(values.persons[0].answers.first_name).toBe('Maria');
        expect(values.persons[0].answers.consent_privacy).toBe(true);
        expect(onSubmitted).toHaveBeenCalledWith({ success: true, act_id: 'a1', person_count: 1 });
    });

    it('blocks submit and shows validation errors when required fields are missing', async () => {
        const user = userEvent.setup();
        renderForm({ submit });

        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(submit).not.toHaveBeenCalled();
        expect(await screen.findAllByText('Dieses Feld ist erforderlich.')).not.toHaveLength(0);
    });

    it('maps 422 validation errors from the backend to the matching fields', async () => {
        const user = userEvent.setup();
        const apiError = new Error('Unprocessable') as Error & { status: number; info: unknown };
        apiError.status = 422;
        apiError.info = { errors: { 'persons.0.answers.first_name': ['Der Vorname ist ungültig.'] } };
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(await screen.findByText('Der Vorname ist ungültig.')).toBeInTheDocument();
        expect(await screen.findByText('Bitte prüfe die markierten Felder.')).toBeInTheDocument();
    });

    it('renders server-side photo errors under the photo upload', async () => {
        const user = userEvent.setup();
        const apiError = new Error('Unprocessable') as Error & { status: number; info: unknown };
        apiError.status = 422;
        apiError.info = { errors: { 'persons.0.photos': ['Maximal 5 Fotos pro Person.'] } };
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(await screen.findByTestId('model-photos-error')).toHaveTextContent('Maximal 5 Fotos pro Person.');
    });

    it('surfaces a file-level 422 (stored-byte gate) that maps to no rendered field', async () => {
        const user = userEvent.setup();
        // ModelFileStore::storeUpload() rejects with a bare `file` key. No
        // field in this form renders `file`, so without the general-error path
        // the user would only see "Bitte prüfe die markierten Felder." with no
        // marked field and no server text.
        const apiError = new Error('Unprocessable') as Error & { status: number; info: unknown };
        apiError.status = 422;
        apiError.info = {
            errors: {
                file: ['Das Bild überschreitet nach der EXIF-Bereinigung die erlaubte Dateigröße. Bitte eine kleinere Datei hochladen.'],
            },
        };
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        const generalError = await screen.findByTestId('model-registration-general-error');
        expect(generalError).toHaveTextContent(
            'Das Bild überschreitet nach der EXIF-Bereinigung die erlaubte Dateigröße. Bitte eine kleinere Datei hochladen.',
        );
        // No field was marked, so the generic hint would point nowhere.
        expect(generalError).not.toHaveTextContent('Bitte prüfe die markierten Felder.');
    });

    it('maps an indexed multiselect error to the rendered parent field', async () => {
        const user = userEvent.setup();
        // Laravel's wildcard validation emits indexed keys for array values.
        // The form renders the parent field, so the error must not be lost
        // under `...preferred_contact.0`.
        const apiError = new Error('Unprocessable') as Error & { status: number; info: unknown };
        apiError.status = 422;
        apiError.info = { errors: { 'persons.0.answers.preferred_contact.0': ['Bitte mindestens eine Option wählen.'] } };
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(await screen.findByText('Bitte mindestens eine Option wählen.')).toBeInTheDocument();
        // The error is marked inline, so the general area keeps the hint.
        expect(await screen.findByText('Bitte prüfe die markierten Felder.')).toBeInTheDocument();
    });

    it('surfaces an unknown or not-rendered question path in the general error area', async () => {
        const user = userEvent.setup();
        // `unknown_question` is not part of the catalogue and `age_proof` is
        // only rendered once a protected category is selected — neither path
        // has a renderer, so both messages belong into the general area.
        const apiError = new Error('Unprocessable') as Error & { status: number; info: unknown };
        apiError.status = 422;
        apiError.info = {
            errors: {
                'persons.0.answers.unknown_question': ['Dieses Feld gibt es nicht.'],
                'persons.0.age_proof': ['Der Altersnachweis ist ungültig.'],
            },
        };
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        const generalError = await screen.findByTestId('model-registration-general-error');
        expect(generalError).toHaveTextContent('Dieses Feld gibt es nicht.');
        expect(generalError).toHaveTextContent('Der Altersnachweis ist ungültig.');
    });

    it('keeps the generic hint next to an unmapped server message in a mixed 422', async () => {
        const user = userEvent.setup();
        // Mixed: one error has a renderer, one has none. The hint for the
        // marked field and the unmapped server message must both survive.
        const apiError = new Error('Unprocessable') as Error & { status: number; info: unknown };
        apiError.status = 422;
        apiError.info = {
            errors: {
                'persons.0.answers.first_name': ['Der Vorname ist ungültig.'],
                file: ['Das Bild ist zu groß.'],
            },
        };
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        // The field-bound error stays inline.
        expect(await screen.findByText('Der Vorname ist ungültig.')).toBeInTheDocument();
        const generalError = await screen.findByTestId('model-registration-general-error');
        expect(generalError).toHaveTextContent('Das Bild ist zu groß.');
        expect(generalError).toHaveTextContent('Bitte prüfe die markierten Felder.');
    });

    it('falls back to the generic hint when a 422 carries an empty errors object', async () => {
        const user = userEvent.setup();
        // A malformed 422 (`errors: {}`) carries neither a mappable field nor
        // a server message. Without a fallback the form would be cleared
        // without any feedback, which reads like a successful submit.
        const apiError = new Error('Unprocessable') as Error & { status: number; info: unknown };
        apiError.status = 422;
        apiError.info = { errors: {} };
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        const generalError = await screen.findByTestId('model-registration-general-error');
        expect(generalError).toHaveTextContent('Bitte prüfe die markierten Felder.');
    });

    it.each([409, 410, 404])('routes a fatal submit %i to the error page instead of an inline form error', async (status) => {
        const user = userEvent.setup();
        const onFatalError = vi.fn();
        const apiError = new Error(status === 409 ? 'Diese Einladung wurde bereits verwendet.' : 'Diese Einladung ist abgelaufen.') as Error & { status: number };
        apiError.status = status;
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit, onFatalError });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(onFatalError).toHaveBeenCalledTimes(1);
        expect(onFatalError).toHaveBeenCalledWith(apiError.message);
        // No inline error banner is rendered — the parent swaps to the error page.
        expect(screen.queryByText('Bitte prüfe die markierten Felder.')).not.toBeInTheDocument();
        expect(screen.queryByText(apiError.message)).not.toBeInTheDocument();
    });

    it('keeps a non-fatal submit error (e.g. 500) as an inline form error', async () => {
        const user = userEvent.setup();
        const onFatalError = vi.fn();
        const apiError = new Error('Serverfehler') as Error & { status: number };
        apiError.status = 500;
        submit.mockRejectedValueOnce(apiError);

        renderForm({ submit, onFatalError });

        await user.type(screen.getByLabelText('Vorname'), 'Maria');
        await user.type(screen.getByLabelText('E-Mail'), 'maria@example.com');
        await user.click(screen.getByLabelText('DSGVO'));
        await user.click(screen.getByLabelText('Alle Personen einverstanden'));
        await user.click(screen.getByRole('button', { name: /registrierung absenden/i }));

        expect(onFatalError).not.toHaveBeenCalled();
        expect(await screen.findByText('Serverfehler')).toBeInTheDocument();
    });
}, 15_000);
