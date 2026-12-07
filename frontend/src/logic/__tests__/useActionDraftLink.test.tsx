import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { useActionDraftLink } from '../useActionDraftLink';

function Entry() {
    useActionDraftLink();
    return <p>Domain-Ansicht</p>;
}

function Detail() {
    const { id } = useParams<{ id: string }>();
    return <p data-testid="draft-id">{id}</p>;
}

function renderAt(path: string) {
    return render(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/admin-orders" element={<Entry />} />
                <Route path="/admin-contracts" element={<Entry />} />
                <Route path="/galleries/:slug" element={<Entry />} />
                <Route path="/orgs/:id" element={<Entry />} />
                <Route path="/aktionen/:id" element={<Detail />} />
            </Routes>
        </MemoryRouter>,
    );
}

const DRAFT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

describe('useActionDraftLink', () => {
    it.each([
        `/admin-orders?draft=${DRAFT_ID}`,
        `/orgs/org-1?collectiveInvoiceDraft=${DRAFT_ID}`,
    ])('opens the review surface for %s', (path) => {
        renderAt(path);
        expect(screen.getByTestId('draft-id')).toHaveTextContent(DRAFT_ID);
    });

    it.each(['mailDraft', 'inviteDraft'])('leaves %s on the domain page for the prefill hook', (param) => {
        renderAt(`/galleries/sommer-2026?${param}=${DRAFT_ID}`);
        expect(screen.getByText('Domain-Ansicht')).toBeInTheDocument();
        expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    });

    it('leaves closeDraft on the contract page for the contract prefill', () => {
        renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        expect(screen.getByText('Domain-Ansicht')).toBeInTheDocument();
        expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    });

    it('leaves the domain page in place without a draft parameter', () => {
        renderAt('/admin-orders?tab=offen');
        expect(screen.getByText('Domain-Ansicht')).toBeInTheDocument();
        expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    });

    it('ignores a malformed draft id instead of opening a broken link', () => {
        renderAt('/admin-orders?draft=not-a-draft');
        expect(screen.getByText('Domain-Ansicht')).toBeInTheDocument();
        expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    });
});
