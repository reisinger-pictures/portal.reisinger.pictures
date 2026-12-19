---
domain: ecommerce
topic: legal-evidence-and-disputes
status: active
---

# Technical Concept: Legal Evidence & Dispute Handling

## 1. The "Evidence Package" (payment-provider disputes)
When a customer purchases digital goods, they must explicitly waive their right of withdrawal (\`withdrawal_waived\` flag). 
If a customer initiates a chargeback (Dispute) with the payment provider — Mollie is the only provider (D-63) — the photographer must provide evidence that the digital goods were delivered.

**The Evidence Package consists of:**
1. **The Invoice (PDF):** Generated automatically and stored immutably in \`invoice_snapshots\`. Contains the IP address of the buyer at the time of checkout.
2. **The Audit Log:** The \`download_logs\` table tracks exactly when the specific user (or their guest session) downloaded the files (single images or ZIPs).
3. **The Payment Confirmation:** The \`Order\` status transitioning from \`pending_payment\` to \`paid\`, applied only after a verified provider \`paid\` status (webhook or reconciliation), not from a redirect parameter.

## 2. Access Control During Disputes
When a verified provider chargeback/refund status arrives, the system reacts immediately to mitigate further damages:
- **Lockout:** The order status is changed to \`disputed\` (or \`refunded\` for a full refund).
- **Download Prevention:** The \`DownloadController\` actively checks the order status. If the status is \`disputed\`, \`refunded\`, or \`cancelled\`, all ZIP and high-res single-image downloads associated with this order are blocked (HTTP 403 Forbidden).
- **Notification:** The internal accounting team is notified via email about the dispute so they can manually gather the Evidence Package and upload it to the provider's dashboard.

## 3. Rücktrittsrechts-Compliance (übernommener SOLL-Zustand)

Der **digitale Download-Shop** verkauft ausschließlich digitale Inhalte; Kaufverträge dort erfordern die ausdrücklich erklärte und protokollierte Zustimmung zum Erlöschen nach **§ 18 Abs. 1 Z 11 FAGG**. Diese Shop-Regel sagt nichts über die getrennt implementierte Rücktrittsfunktion für Dienstleistungsverträge im [Vertragsmodul](10-digital-contracts.md) aus.

**1. Widerrufsverzicht-Zustimmung (Checkbox):** Pflichtfeld \`withdrawal_waived\` im Checkout — eine eigene, nicht vorausgewählte Checkbox direkt über dem Kaufen-Button. Der Text nennt ausdrücklich den sofortigen Download sowie das Erlöschen des Rücktritts- bzw. Widerrufsrechts. Die Checkbox wird nur bei echten Käufen gerendert; Angebots-Requests (Quote-Requests) sind ausgenommen. Server-seitig erzwungen: \`CheckoutService\` antwortet mit HTTP 422, wenn \`! $isQuoteRequest && ! $request->boolean('withdrawal_waived')\`. Die Prüfung erfolgt vor der Token-Verarbeitung und gilt damit auch für den \`quote_token\`-Flow (Offer-Kauf).

**2. Protokollierung (Beweislast):** Die Zustimmung wird zweifach persistiert:
- auf der Order: \`orders.withdrawal_waived\` (boolean) + \`orders.withdrawal_consent_at\` (Timestamp),
- unveränderlich im Invoice-Snapshot: \`customer_details.withdrawal_consent\` mit \`waived\`, \`at\` (ISO-8601) und \`text\` (wörtlicher Zustimmungstext mit §-18-Abs-1-Z-11-FAGG-Referenz).

**3. Bestätigung auf dauerhaftem Datenträger:** Bei gesetzter Zustimmung enthalten die Kaufmail (\`InvoiceMail\`) sowie das Rechnungs-PDF einen Absatz, der die Zustimmung samt Erlöschen des Rücktrittsrechts im Wortlaut bestätigt — inklusive Zustimmungs-Zeitstempel („… (erteilt am …)“ bzw. „Ihre Zustimmung wurde am … erteilt.“). Damit ist die Bestätigungs-Pflicht auf dauerhaftem Datenträger erfüllt. Ohne Zustimmung wird dieser Absatz nicht ausgegeben.

**4. Rechtstexte:** Die AGB/Lizenzbedingungen (Frontend-Route \`/license-terms\`) enthalten die digitale-Inhalte-Klausel (§ 18 Abs. 1 Z 11 FAGG) und verweisen auf die Widerrufsbelehrung; die Frontend-Route \`/widerruf\` ist die Widerrufsbelehrung mit dem Erlöschen-Absatz.

**5. Shop-Abgrenzung:** Der digitale Download-Shop verkauft keine physischen Waren; die Aussage, dass dort kein § 13a-FAGG-Button für physische Artikel erforderlich ist, ist auf diesen Shop begrenzt. Sie hebt die separat bereitgestellte Rücktrittsfunktion für Serviceverträge nicht auf.

## Related
- [Licensing and downloads](02-licensing-and-downloads.md) — download_logs / invoice_snapshots origin
- [Retired Stripe checkout flow](09-stripe-checkout-flow.md) — historical record of the removed provider flow; current payments: [Mollie payments](../infrastructure/30-mollie-payments.md)
