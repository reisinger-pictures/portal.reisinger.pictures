import { Trans } from '@lingui/react/macro';

/**
 * UX-A02 (#216): GWG-Sofortabschreibung ist keine Eigenschaft beweglicher
 * Güter, sondern hängt von der gepinnten Grenze, dem Anschaffungsjahr und
 * der Zugehörigkeit zum Betriebsvermögen ab (gwgEligible in
 * `frontend/src/logic/eaAssetGwg.ts`). Anlegen- und Bearbeiten-Dialog
 * rendern denselben Hinweis aus dieser einen Komponente, damit der Wortlaut
 * nicht auseinanderläuft.
 */
export function MovableAssetDepreciationHint() {
    return (
        <Trans>Die Abschreibung richtet sich nach der Nutzungsdauer; eine sofortige Abschreibung als geringwertiges Wirtschaftsgut ist nur möglich, wenn die Anschaffungskosten unter der festgelegten Grenze liegen und das Gut im betrachteten Jahr angeschafft wurde – Privatanlagen (Nutzungseinlagen) sind ausgeschlossen.</Trans>
    );
}
