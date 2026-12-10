import {readFileSync} from 'node:fs';
import path from 'node:path';
import {expect, test} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';
import {browserAuthHeaders} from '../../helpers/BrowserAuthHeaders';

/** Escape a literal name before embedding it in an anchored RegExp. */
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const sampleImagePath = path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg');
const sampleImage = readFileSync(sampleImagePath);

type GalleryFixture = {
    id: string;
    name: string;
};

/**
 * Flaky history (CI 45282235119) — file:
 * frontend/tests/e2e/admin/galleries/meta-gallery-licensing.spec.ts
 * - "resolves mixed child presets and keeps the group coupon tab available"
 *   Cause: "Alle ausklappen" was clicked before the gallery tree had loaded,
 *   and the nested child link was clicked without waiting for it to appear.
 *   Attempt 2 (CI 45285427570): groups render as <summary>, not links, so a
 *   group-link wait could never succeed; the child group text then resolved
 *   but was hidden inside the collapsed parent. Attempt 3 (CI 45287755403):
 *   TreeNode initialises prevSignal at mount, so an early expand click opens
 *   nothing. The spec now waits for the top-level group (visible once loaded)
 *   before expanding, then waits for the nested gallery link. Attempt 4
 *   (CI 45289915137): the CI log shows "element(s) not found" at line 160 in
 *   all three retries — the gallery link renders as "<name> Delivery" because
 *   TreeNode adds a type badge inside the link, so `exact: true` can never
 *   match. The locator now anchors the name at the start and tolerates the
 *   trailing badge. Owner granted a fourth attempt after three failures.
 */
test.describe('Meta-gallery child licensing', () => {
    let helper: E2ESessionHelper;
    let testUser: {email: string; password: string; id: string};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('resolves mixed child presets and keeps the group coupon tab available', {
        tag: ['@regression', '@feature:meta-gallery'],
    }, async ({page, request}) => {
        test.setTimeout(120000);

        const suffix = Math.random().toString(36).substring(2, 8);
        const headers = {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
        };
        const groupResponse = await request.post('/api/management/gallery-groups', {
            data: {name: `E2E Meta Licensing ${suffix}`},
            headers,
        });
        const groupBody = await groupResponse.text();
        expect(groupResponse.ok(), groupBody).toBeTruthy();
        const groupId = (JSON.parse(groupBody) as {group?: {id?: string}}).group?.id;
        if (!groupId) throw new Error('Meta-gallery group was created without an id');
        helper.trackGroup(groupId);

        const childGroupResponse = await request.post('/api/management/gallery-groups', {
            data: {
                name: `E2E Meta Child ${suffix}`,
                parent_id: groupId,
            },
            headers,
        });
        const childGroupBody = await childGroupResponse.text();
        expect(childGroupResponse.ok(), childGroupBody).toBeTruthy();
        const childGroupId = (JSON.parse(childGroupBody) as {group?: {id?: string}}).group?.id;
        if (!childGroupId) throw new Error('Child meta-gallery group was created without an id');
        helper.trackGroup(childGroupId);
        const childGroupName = `E2E Meta Child ${suffix}`;

        const presetA = await helper.createVolumePreset({
            name: `E2E Meta Preset A ${suffix}`,
            tiers: [
                {min_quantity: 0, price_cents: 4100},
                {min_quantity: 2, price_cents: 3500},
            ],
        });
        const presetB = await helper.createVolumePreset({
            name: `E2E Meta Preset B ${suffix}`,
            tiers: [{min_quantity: 0, price_cents: 6200}],
        });
        helper.trackPreset(String(presetA.id));
        helper.trackPreset(String(presetB.id));

        const definitions = [
            {name: `E2E Meta Scope ${suffix}`, groupId, licensingMode: 'scope_licensing' as const, presetId: null},
            {name: `E2E Meta Volume A Direct ${suffix}`, groupId, licensingMode: 'volume_licensing' as const, presetId: presetA.id},
            {name: `E2E Meta Volume A Child ${suffix}`, groupId: childGroupId, licensingMode: 'volume_licensing' as const, presetId: presetA.id},
            {name: `E2E Meta Volume B ${suffix}`, groupId: childGroupId, licensingMode: 'volume_licensing' as const, presetId: presetB.id},
        ];
        const galleries: GalleryFixture[] = [];
        for (const definition of definitions) {
            const response = await request.post('/api/management/galleries', {
                data: {
                    name: definition.name,
                    slug: `${definition.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${suffix}`,
                    type: 'delivery',
                    is_public: true,
                    gallery_group_id: definition.groupId,
                    licensing_mode: definition.licensingMode,
                    volume_preset_id: definition.presetId,
                },
                headers,
            });
            const responseBody = await response.text();
            expect(response.ok(), responseBody).toBeTruthy();
            const galleryId = (JSON.parse(responseBody) as {gallery?: {id?: string}}).gallery?.id;
            if (!galleryId) throw new Error(`${definition.name} was created without an id`);
            helper.trackGallery(galleryId);
            galleries.push({id: galleryId, name: definition.name});

            const uploadResponse = await request.post('/api/management/upload', {
                headers: {Accept: 'application/json', Cookie: helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken())},
                multipart: {
                    gallery_id: galleryId,
                    lr_uuid: `e2e-meta-${galleryId}`,
                    file: {
                        name: 'sample.jpg',
                        mimeType: 'image/jpeg',
                        buffer: sampleImage,
                    },
                },
            });
            expect(uploadResponse.ok(), await uploadResponse.text()).toBeTruthy();
        }

        const termsRequests: string[] = [];
        page.on('request', requestEvent => {
            const url = new URL(requestEvent.url());
            if (url.pathname === '/api/settings/license-pricing' && url.searchParams.has('gallery_id')) {
                termsRequests.push(url.searchParams.get('gallery_id') ?? '');
            }
        });

        await new AuthHelper(page).login(testUser.email, testUser.password);
        // The fixtures above are admin-created, so a photographer would see an
        // empty tree: the tree prunes every group whose galleries are outside
        // getAllowedGalleryIds(). Group membership feeds that list recursively,
        // so assign both meta-gallery groups before navigating.
        await helper.assignUserToGalleryGroups(testUser.id, [groupId, childGroupId]);
        await new SidebarHelper(page).navigateTo('Galerien & Ordner');

        const main = page.getByRole('main');
        // Der Baum lädt asynchron. TreeNode initialisiert prevSignal beim Mount
        // mit dem dann aktuellen expandSignal — ein zu früher "Alle ausklappen"-
        // Klick öffnet danach gemountete Knoten nicht. Die Top-Level-Gruppe ist
        // als <summary> sichtbar, sobald der Baum geladen ist; die Kindgruppe
        // bleibt dagegen hidden, bis der Parent aufgeklappt ist.
        await expect(main.getByText(`E2E Meta Licensing ${suffix}`, {exact: true})).toBeVisible({timeout: 15000});
        await main.getByRole('button', {name: 'Alle ausklappen'}).click();
        const nestedGalleryName = definitions[2].name;
        // TreeNode renders the gallery link as "<name> <Delivery|Auswahl>": the
        // type badge is part of the accessible name, so `exact: true` resolves
        // to zero elements. Anchor the name at the start instead.
        const nestedGalleryLink = main.getByRole('link', {
            name: new RegExp(`^${escapeRegExp(nestedGalleryName)}(?:\\s|$)`),
        });
        await expect(nestedGalleryLink).toBeVisible({timeout: 15000});
        await nestedGalleryLink.click();
        // Anchored regex, not `exact`: the detail heading reads
        // "<gallery> Galerie bearbeiten", so an exact match on the bare gallery
        // name never resolves. The prefix still pins the gallery identity.
        await expect(main.getByRole('heading', {name: new RegExp(`^${nestedGalleryName}`)})).toBeVisible();
        await expect(main.getByRole('link', {name: childGroupName, exact: true})).toBeVisible();
        const parentGroupLink = main.getByRole('link', {name: `E2E Meta Licensing ${suffix}`, exact: true});
        await expect(parentGroupLink).toBeVisible({timeout: 15000});
        await parentGroupLink.click();
        await expect(page).toHaveURL(new RegExp(`/meta/${groupId}$`));

        const pricingSection = main.getByRole('region', {name: 'Preise nach Untergalerie'});
        await expect(pricingSection).toBeVisible({timeout: 15000});
        await expect(main.getByRole('tab', {name: 'Gutscheine'})).toBeVisible();
        const presetAGroup = pricingSection.getByRole('article')
            .filter({hasText: definitions[1].name});
        const presetBGroup = pricingSection.getByRole('article')
            .filter({hasText: definitions[3].name});
        const scopeGroup = pricingSection.getByRole('article')
            .filter({hasText: definitions[0].name});
        await expect(presetAGroup).toContainText(definitions[2].name);
        await expect(presetAGroup).toContainText('2 Bilder');
        await expect(presetAGroup).toContainText('35,00 €');
        await expect(presetAGroup).toContainText('70,00 €');
        const presetAGalleryIds = await presetAGroup.getAttribute('data-gallery-ids');
        expect(presetAGalleryIds).toContain(galleries[1].id);
        expect(presetAGalleryIds).toContain(galleries[2].id);
        await expect(presetBGroup).toContainText('62,00 €');
        await expect(scopeGroup).toContainText('Scope-Lizenz');
        await expect(pricingSection).toContainText('132,00 €');
        expect(termsRequests).toEqual(expect.arrayContaining(galleries.map(gallery => gallery.id)));
    });
});
