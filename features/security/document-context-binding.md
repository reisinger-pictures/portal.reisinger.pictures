# Document context binding (encrypted storage)

**Status:** Contract defined; code and unit tests added in this change. The
backend quality gate runs in CI — this host does not execute backend suites.

## Threat model

Accounting receipts will be stored as encrypted files on the private `local`
disk via `ercsctt/laravel-file-encryption` (AES-256-GCM, chunked). The package
authenticates each chunk with the chunk index as its **only** AAD
(`pack('N', $chunkIndex)` in `encryptChunk()` / `decryptChunk()`). That detects
reordering but knows nothing about the tenant or the document: someone holding
a DB dump or a backup can copy one tenant's ciphertext into another tenant's
storage slot (or repoint a different document at the same blob) and the GCM
tags still verify. The caller would then receive another party's plaintext.

`BoundFileEncryption` closes that gap at the application layer by storing a
versioned context header **inside** the encrypted payload and requiring an
exact match on both IDs at read time. Mismatch, missing/invalid envelope and
decryption failure all raise `DocumentContextMismatchException`; there is no
code path that delivers the bytes anyway.

The binding is independent of, and does not replace:

- **authorization** — the caller must still establish that the requesting user
  may read the document; the binding only proves the ciphertext is in its
  intended slot,
- **A-Trust PDF signatures** — those vouch for who signed the document's
  content,
- **EUR-DATA-HASH** — that vouches for content identity, not storage placement.

Out of scope by design: a caller who controls both the ciphertext and the key
can mint a new envelope; a file replaced *within the same tenant and document
context* is indistinguishable here. Both need separate controls (key hygiene,
content hashes/signatures). Plaintext necessarily exists transiently in PHP
memory during write and read.

## Format

The bytes handed to `FileEncrypter::encryptFile()` are:

```
KUBND:v1:{"tenant_id":"<tenant>","document_id":"<document>"}\n<raw document bytes>
```

- `KUBND:v1:` — fixed, versioned prefix; an unknown version is rejected.
- one single-line JSON object with exactly the two string keys `tenant_id`
  and `document_id`, both non-empty; terminated by the first `\n`.
- everything after that newline is the payload — opaque binary, possibly empty.

Because the header lives inside the GCM ciphertext, an attacker with only a
dump/backup cannot edit the bound IDs without breaking authentication. The
version field leaves room for a future envelope migration without silently
accepting a foreign format.

## Call contract

- `App\Support\BoundFileEncryption::store(string $path, string $plainContents, string $tenantId, string $documentId): void`
  — non-empty IDs; writes to `Storage::disk('local')` at `$path` (an existing
  file at that path is replaced, so callers use their own unique paths). The
  envelope is written to a temporary `.plain-<random>` file with mode `0600`
  and removed in a `finally` block; the marker lets
  `ModelFileStore::cleanupOrphanedTempFiles()` sweep it after a hard crash.
- `read(string $path, string $tenantId, string $documentId): string` — both
  values must match the stored header byte-exactly (`hash_equals`). Fails
  closed with `App\Exceptions\DocumentContextMismatchException` on any
  deviation, invalid/missing envelope, missing file or decrypt error. No
  exception message contains document plaintext or the bound/expected
  tenant/document ID values; messages name only the caller-supplied storage path.
- `isBound(string $path): bool` — format probe only: true when a well-formed
  v1 envelope is present, false for legacy/unbound, corrupted or
  undecryptable files. It performs no context check and must not be used as
  an authorization decision.

Pass IDs from server-side state (tenant resolved from the session/token,
document ID from the database row), never from an untrusted request field, and
keep them stable for the lifetime of the stored file.

`ModelFileStore` is unchanged; it remains the contract for model photos and
age proofs. This class is additive and is used for bookkeeping/receipt storage
and for contract identity documents (#344).

## Contract identity documents (#344)

An identity upload is stored only after verification, as an encrypted envelope
at `contracts/{brand}/{contract_id}/identity/{documentId}.{ext}` on the private
`local` disk, bound to `tenantId = brand` and `documentId = <row id>`. There is
no delivery endpoint: the file is never served to the signer, to management or
to a public URL, and `storage_path` is hidden on the model and absent from every
API response. Only the signer's own token can create a row, so a foreign
contract or brand cannot be addressed through this path. Rejected uploads are
deleted before any write — neither ciphertext nor metadata survives — and a
transaction failure after the write removes the freshly stored file. The image
is retained while the verification is needed for the signing window; after that
window the row no longer authorizes a signature, and deletion of the file and
row follows the tenant's identity-data retention and erasure process (no
automatic retention loop exists yet). No birthdate, raw OCR text or image bytes
are written to the database.

### Invalidation and retention (#345)

When staff invalidates a document, the `contract_identity_documents` row keeps its bound ciphertext and gains `invalidated_at`, `invalidated_by` and `invalidated_reason`; the same row no longer satisfies the signing gate (`hasValidDocument()` ignores invalidated rows). The **file is not deleted on invalidation** — it stays on the private `local` disk until the tenant's identity-data deletion/erasure routine removes it, exactly like an expired but not yet deleted verification. Invalidation is an authorisation state change, not a deletion, and the audit trail needs to keep the record of what was rejected. There is still **no retrieval endpoint**: the file is never served to the signer, to management or to a public URL; `storage_path` remains hidden on the model and absent from every API response. A fresh upload creates a new row and a new uniquely bound file; the invalidated ciphertext is not repointed. Once the 48-hour re-sign window has expired, both reading and uploading are refused in the locked path with **410** before any file or row is written, so an abandoned window cannot accumulate unverified documents.

### Recipient scope of the PDF identity page (#346) — superseded by #355, mail part reversed 2026-12-13

**The recipient-specific scope described in this section was replaced by #355 and its mail-distribution part was reversed again on 2026-12-13 (DSGVO deep review F1).** The management download still carries the complete PDF with the identity pages of all signed signers, but closure mails now contain only the recipient signer's own identity page: `ContractPdfService::generate()` takes an optional recipient (`ContractClosedMail` passes its `recipientEmail`), filters identity pages to that signer, and fails closed for empty/non-signer addresses. The current rule and its verification are documented in [`features/crm/04-birthdate-age-verification.md`](../crm/04-birthdate-age-verification.md#ausweisbild-im-finalen-vertrags-pdf-355).

Historical scope (not current behaviour): the signed contract PDF carried one identity audit page per signed signer with a document of the contract's brand — verification result, OCR method, check timestamp, name/age flags and, when invalidated, date, German reason and actor — and the closure mail generated the PDF for exactly one recipient address so that a party received only its own signer's page. That filtering was replaced deliberately; the identity data boundary remains that no image of another brand is read, and neither `storage_path`, OCR raw text nor the birthdate appears in the audit payload.

## Derived OCR plaintext

The OCR analysis of a receipt is stored as derived plaintext in
`ea_document_ocr_analyses.text` (Portal #183, migration V078), next to status,
typed reason, the printed external number and the amount candidates. The row is
brand-scoped (`brand` column plus the `(brand, ea_document_id)` unique key) and
its text is reachable only through the authenticated `/api/management/ea/...`
endpoints: the receipt list deliberately omits `text`, while the upload and the
repeat-analysis responses return it (Portal #187). No public or unauthenticated
path serves it.

The accepted boundary is explicit: the derived text is **not** encrypted at
rest in the database. It therefore appears as plaintext in the nightly database
dump, exactly like other derived accounting values, while the original receipt
bytes remain ciphertext in the private storage tree and therefore in its file
backup, not in the database. The text is thus a lossy rendering of receipt
content that the dump does not otherwise contain — a dump reader sees only
these extracted lines, not the receipt. That is accepted because the OCR text
is advisory (no booking, no draft value, no audit entry) and because the dump is
a protected artifact in its own right, not a published dataset. This paragraph
documents the boundary rather than changing it; no access path was widened and
no security finding was raised for it.

Our own `receipt_no` stays the only matching number for month, completeness and
signature. `external_receipt_no` is the number printed on the receipt: a hint
that may be missing or repeated (for example a correction carrying the original
invoice number), never the key to a booking and never compared against
`receipt_no`.

## Monthly signed PDF: content check, not origin check (#311)

`POST /api/management/ea/documents/monthly-signed` accepts the externally
signed **standard** monthly PDF from `GET /api/management/ea/pdf/month`. No
hidden marker is added to the download, no unsigned template is stored, and no
stored original bytes are compared with the upload. The server checks the CMS
signature against the uploaded PDF's own `/ByteRange` and compares the
extracted text with the monthly report computed at upload time.

Boundaries and residual risks:

- **Content check, not origin check.** A content-identical signed PDF produced
  outside the portal is accepted by design. The check proves "these values
  still fit the current report", not "this file was downloaded from us".
- **No QES claim.** Signet's `isValid()` is a cryptographic check of the CMS
  block only: no certificate chain, trust store or revocation check. A
  self-signed certificate is sufficient for the test path.
- **Staleness is the threat that matters.** Changing a booking or receipt after
  the download changes the rendered text (amount, description, receipt number,
  totals, E1/USt values) and rejects the upload with `stale_content`, even when
  its signature is valid. Shared full-text equality avoids maintaining a
  partial list of "important" values.
- **`pdftotext` extraction scope.** Poppler extracts text regardless of its
  render mode (it is routinely used for invisible OCR layers), so extra hidden
  text makes the full-text comparison fail rather than being ignored. Text
  drawn only as vector outlines or embedded in an image is not extracted;
  such a PDF can pass if its extracted text matches. Both cases stay inside
  the accepted content-not-origin boundary; the comparison is paired with the
  CMS ByteRange check and is not an authenticity proof. Both PDFs require
  successful, nonblank Poppler extraction; invalid UTF-8, a NUL or a Unicode
  replacement character also fails closed. The pure-PHP fallback reads only
  WinAnsi text operators, not CID-encoded embedded-font text, and therefore
  serves only non-binding text hints (period detection); it cannot authorize
  a signed upload. The rendered-text comparison cannot recover characters
  omitted by the renderer (e.g. unsupported font glyphs).
- **Tenant isolation is unchanged.** The document row, the stored ciphertext
  and `downloadSigned()` are brand-scoped and bound to the document ID; the
  content check adds no cross-brand read path.

## Gates

- Unit tests: `backend/tests/Unit/Support/BoundFileEncryptionTest.php`. They
  cover the exact-byte roundtrip, wrong tenant, wrong document, ciphertext
  relocation, malformed envelopes (no plaintext leak), decrypt failure under a
  rotated key, absence of plaintext and temp files on disk, empty-ID rejection
  and the multi-chunk path. They use
  the documented PHPUnit test key (base64 of 32 `X` bytes) and the same
  `FileEncrypter::clearResolvedInstances()` reset as `ModelFileEncryptionTest`.
- Scoped run: `cd backend && php artisan test --filter BoundFileEncryptionTest`.
  The full backend gate `php artisan test` remains authoritative.
- Static checks for this change: `php -l` on every new PHP file and
  `git diff --check`. No suite was run on this host.
