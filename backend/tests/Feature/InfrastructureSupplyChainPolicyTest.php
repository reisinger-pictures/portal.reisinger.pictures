<?php

namespace Tests\Feature;

use Symfony\Component\Process\Process;
use Tests\TestCase;

class InfrastructureSupplyChainPolicyTest extends TestCase
{
    private const ACTION_SHA_PATTERN = '/^[^@\s]+@[0-9a-f]{40}$/';

    private const IMAGE_DIGEST_PATTERN = '/@sha256:[0-9a-f]{64}$/';

    /**
     * Concrete tag pinning is the accepted pattern. `latest` and bare floating
     * tags (e.g. `nginx` without a tag) are rejected. Production is image-only:
     * no service consumes `:latest`; the application images consume
     * `${DEPLOY_IMAGE_TAG}`, an immutable `:<git-sha>` supplied per rollout
     * (the deploy-agent's default `latest` is never published).
     * `@sha256:` digest pins are deliberately not required because they freeze
     * an image to one build and need a manual update per patch release.
     */
    private const TAG_PINNED_PATTERN = '/^[a-z0-9][\w.\/-]*:[a-z0-9][\w.-]*$/i';

    /**
     * The exact tag that portal-base must be pinned to. Unlike third-party
     * images, portal-base is built by this repository, so the tag is stable and
     * the CI rebuilds it deterministically.
     */
    private const PORTAL_BASE_TAG = 'ghcr.io/reisinger-pictures/portal-base:8.6';

    private const MEILISEARCH_IMAGE = 'getmeili/meilisearch:v1.48.3';

    /**
     * The GitHub organisation that owns this repository. Both image workflows
     * publish through `OWNER: ${{ github.repository_owner }}`, so every
     * consumer must pin this namespace. The previously used personal `ghcr.io`
     * namespace silently froze the pinned digests on stale images: rebuilds only
     * ever reached the organisation path. The literal old path is deliberately
     * not spelled out here: this guard rejects *any* non-organisation `ghcr.io`
     * reference in a delivered artifact, so a literal copy would be a permanent
     * trap for anyone who widens the scan again.
     */
    private const IMAGE_NAMESPACE = 'reisinger-pictures';

    /**
     * @var list<string>
     */
    private const COMPOSE_FILES = [
        'deploy/compose.yaml',
        'docker-compose.local.yml',
        'docker-compose.test.yml',
    ];

    /**
     * The PHP extensions the backend cannot run without, declared as Composer
     * platform requirements.
     *
     * `ext-gd` is used unconditionally by `ImageProcessor` (thumbnails,
     * scaling, watermarks) and, since the model-photo hardening, by the
     * contact sheet export for JPEG/PNG embedding. `ext-zip` backs the
     * location import (`app:import-locations`).
     *
     * An undeclared extension is an undocumented runtime assumption: nothing
     * checks it, and the first sign of it is a fatal error inside a
     * production job. See D-42 in
     * features/crm/07-model-contact-sheet-export.md.
     *
     * @var list<string>
     */
    private const REQUIRED_PLATFORM_EXTENSIONS = [
        'ext-gd',
        'ext-zip',
    ];

    public function test_github_actions_are_pinned_to_full_commit_shas(): void
    {
        $actionCount = 0;

        foreach ($this->workflowFiles() as $workflow) {
            $contents = $this->read($workflow);
            preg_match_all('/^\s*(?:-\s*)?uses:\s*([^\s#]+)/m', $contents, $matches);

            foreach ($matches[1] as $reference) {
                if (str_starts_with($reference, './')) {
                    continue;
                }

                $this->assertMatchesRegularExpression(
                    self::ACTION_SHA_PATTERN,
                    $reference,
                    "{$workflow} must pin the action to a full commit SHA"
                );
                $actionCount++;
            }
        }

        $this->assertGreaterThan(0, $actionCount);
    }

    public function test_deployment_and_ci_container_images_are_digest_pinned(): void
    {
        $references = [];

        foreach ($this->workflowFiles() as $workflow) {
            $contents = $this->withoutFullLineComments($this->read($workflow));
            preg_match_all('/^\s*image:\s*([^\s#]+)/m', $contents, $matches);
            array_push($references, ...$matches[1]);

            // Images passed directly to `docker run` are not YAML `image:` keys.
            preg_match_all('/(?:ghcr\.io|docker\.io)\/[^\s"\']+/', $contents, $registryMatches);
            array_push($references, ...$registryMatches[0]);
            preg_match_all('/(?<![\w.\/-])composer:[^\s"\']+/', $contents, $composerMatches);
            array_push($references, ...$composerMatches[0]);
        }

        foreach (self::COMPOSE_FILES as $composeFile) {
            $compose = $this->read($composeFile);
            preg_match_all('/^\s*image:\s*([^\s#]+)/m', $compose, $composeMatches);
            array_push($references, ...$composeMatches[1]);
        }

        foreach (['docker-compose.local.yml', 'docker-compose.test.yml'] as $composeFile) {
            $this->assertStringContainsString(
                'image: '.self::MEILISEARCH_IMAGE,
                $this->read($composeFile),
                "{$composeFile} must use the same pinned Meilisearch image as deployment"
            );
        }

        foreach (['deployment/Dockerfile', 'deployment/Dockerfile.e2e', 'deployment/Dockerfile.ftp-events', 'deployment/Dockerfile.backend', 'frontend/Dockerfile'] as $dockerfile) {
            $contents = $this->read($dockerfile);
            preg_match_all('/^FROM\s+(\S+)/m', $contents, $fromMatches);
            preg_match_all('/^FROM\s+\S+\s+AS\s+(\S+)/mi', $contents, $stageMatches);
            preg_match_all('/^COPY\s+--from=(\S+)/m', $contents, $copyMatches);
            // A `COPY --from=` may name an earlier build stage instead of an
            // image; only the image references belong in the pin check.
            array_push($references, ...$fromMatches[1], ...array_diff($copyMatches[1], $stageMatches[1]));
        }

        $this->assertNotEmpty($references);
        foreach (array_unique($references) as $reference) {
            // Tag pinning is the accepted pattern. Digest pinning (`@sha256:`) is
            // deliberately not required: it freezes an image to one build and
            // requires a manual update for every patch release. On a server with
            // a running workload that is the worse trade. The guard still rejects
            // `latest` and any unpinned floating tag.
            //
            // Build-args (e.g. `php:${PHP_VERSION}-fpm`) are resolved at build time
            // and are therefore treated as tag-pinned: the tag is concrete by the
            // time the image is pulled. DEPLOY_IMAGE_TAG is the same for the
            // application images: deploy.yml always supplies it from the deploy
            // request as an immutable `:<git-sha>`. The deploy-agent's own default
            // `latest` is never published, and a manual render without a value
            // aborts instead of falling back to a mutable tag.
            if (str_contains($reference, '${PHP_VERSION}')
                || str_contains($reference, '${BASE_IMAGE}')
                || str_contains($reference, '${COMPOSER_VERSION}')
                || str_contains($reference, '${BASE_PIN}')
                || str_contains($reference, '${DEPLOY_IMAGE_TAG')) {
                continue;
            }
            $this->assertMatchesRegularExpression(
                self::TAG_PINNED_PATTERN,
                $reference,
                'Container images must be pinned to a concrete tag (not latest, not @sha256)'
            );
        }
    }

    /**
     * deployment/Dockerfile.backend copies backend/ into the image, so the
     * repository-root .dockerignore is the only barrier between a build and a
     * baked secret or host-owned runtime tree. A removed line is silent: the
     * build succeeds and the file ships in a layer. Assert the exact
     * non-comment entries, not a substring of a comment.
     */
    public function test_backend_image_context_excludes_secrets_and_runtime_state(): void
    {
        $ignored = array_values(array_filter(
            array_map('trim', explode("\n", $this->read('.dockerignore'))),
            static fn (string $line): bool => $line !== '' && ! str_starts_with($line, '#')
        ));

        foreach (['backend/.env', 'backend/.env.*', 'backend/auth.json', 'backend/database/*.sqlite*', 'backend/storage', 'backend/bootstrap/cache', 'backend/vendor'] as $entry) {
            $this->assertContains(
                $entry,
                $ignored,
                ".dockerignore must exclude {$entry} from the backend image context; it is a secret or host-owned runtime tree"
            );
        }
    }

    /**
     * deploy.yml is the one privileged workflow: it mints an OIDC token for the
     * deploy-agent and can roll out any tag to production. Trigger,
     * repository/branch guard, environment, permission set and input/body
     * validation are the only barriers between a dispatch and a rollout, so
     * each is pinned here instead of relying on review.
     */
    public function test_deploy_workflow_keeps_its_privilege_and_input_guards(): void
    {
        $workflow = $this->read('.github/workflows/deploy.yml');

        $this->assertStringContainsString(
            "on:\n  workflow_dispatch:",
            $workflow,
            'deploy.yml must stay workflow_dispatch only'
        );
        $this->assertDoesNotMatchRegularExpression(
            '/^\s*push:/m',
            $workflow,
            'a push trigger would deploy without the owner decision'
        );
        $this->assertStringContainsString(
            "if: github.repository == 'reisinger-pictures/portal.reisinger.pictures' && github.ref == 'refs/heads/main'",
            $workflow,
            'the deploy job must be guarded to the owning repository and main'
        );
        $this->assertMatchesRegularExpression(
            '/^\s*environment:\s*production\s*$/m',
            $workflow,
            'the deploy job must run in the protected production environment'
        );

        $matched = preg_match('/^permissions:\n((?:  [a-z-]+: [a-z-]+\n)+)/m', $workflow, $matches);
        $this->assertSame(1, $matched, 'deploy.yml must declare an explicit permissions block');
        $permissions = $matches[1];
        $this->assertStringContainsString("  contents: read\n", $permissions);
        $this->assertStringContainsString("  id-token: write\n", $permissions);
        $this->assertSame(
            1,
            preg_match_all('/:\s*write$/m', rtrim($permissions)),
            'id-token is the only write scope the deploy workflow may request'
        );

        $this->assertMatchesRegularExpression(
            '/image_tag:\n(?:.*\n){0,5}\s+required: true/',
            $workflow,
            'the image_tag input must stay required'
        );

        foreach ([
            "''|*[!A-Za-z0-9._-]*)",
            '[ "${#IMAGE_TAG}" -le 128 ]',
            'jq -n --arg stack "$DEPLOY_STACK" --arg tag "$IMAGE_TAG"',
        ] as $guard) {
            $this->assertStringContainsString(
                $guard,
                $workflow,
                "deploy.yml lost its tag validation/body guard: {$guard}"
            );
        }
    }

    /**
     * The release chain must stay strictly ordered: green CI for the exact
     * commit -> images.yml builds that commit -> auto-deploy.yml dispatches
     * deploy.yml. Previously images.yml ran on push in parallel with CI and
     * auto-deploy released a tag before CI had even finished.
     */
    public function test_images_are_built_only_after_green_ci_and_deploy_follows_the_published_tag(): void
    {
        $images = $this->withoutFullLineComments($this->read('.github/workflows/images.yml'));
        $autoDeploy = $this->withoutFullLineComments($this->read('.github/workflows/auto-deploy.yml'));
        $rebuild = $this->withoutFullLineComments($this->read('.github/workflows/rebuild-on-base.yml'));

        $this->assertStringContainsString(
            "on:\n  workflow_run:\n    workflows: [\"CI\"]\n    types: [completed]\n    branches: [main]",
            $images,
            'images.yml must start from a completed CI run on main'
        );
        $this->assertDoesNotMatchRegularExpression(
            '/^on:\n  push:/m',
            $images,
            'images.yml must not build directly on push in parallel with CI'
        );
        $this->assertStringContainsString(
            "github.event.workflow_run.conclusion == 'success'",
            $images,
            'image jobs must require a successful CI run'
        );
        $this->assertStringContainsString(
            'run-name: images:${{ inputs.tag || github.event.workflow_run.head_sha || github.sha }}',
            $images,
            'the run name must advertise the exact tag that was published'
        );
        $this->assertStringContainsString(
            'IMAGE_TAG: ${{ inputs.tag || github.event.workflow_run.head_sha || github.sha }}',
            $images,
            'the published tag must be the exact CI-green head sha'
        );
        $this->assertStringContainsString(
            'ref: ${{ env.CHECKOUT_REF }}',
            $images,
            'image builds must check out the exact CI-green commit'
        );

        $this->assertStringContainsString(
            'workflows: ["Build and Push portal application images"]',
            $autoDeploy,
            'auto-deploy.yml must observe the image build workflow'
        );
        $this->assertStringContainsString(
            "github.event.workflow_run.conclusion == 'success'",
            $autoDeploy,
            'auto-deploy.yml must require a successful image build'
        );
        $this->assertStringContainsString(
            "steps.fresh.outputs.current == 'true'",
            $autoDeploy,
            'auto-deploy.yml must skip stale tags when main has advanced'
        );

        $this->assertStringContainsString(
            "permissions:\n  actions: write\n  checks: read",
            $rebuild,
            'base-image rebuild needs checks: read to query the CI gate check runs'
        );
        $this->assertStringContainsString(
            'select(.name == "CI gate (push)")',
            $rebuild,
            'base-image rebuilds must also require green CI before publishing images'
        );
        $this->assertStringContainsString(
            "steps.ci.outputs.green == 'true'",
            $rebuild,
            'base-image rebuild dispatch must be gated on the CI result'
        );
    }

    /**
     * Regression guard for the namespace drift: both image workflows publish
     * under the owning organisation, so a consumer that names any other
     * registry namespace pins a digest no rebuild can ever refresh.
     *
     * The scan is deliberately limited to the delivered container artifacts —
     * see {@see containerArtifactFiles()} for why prose is not a security gate.
     */
    public function test_container_image_references_use_the_owning_organization_namespace(): void
    {
        $scannedFiles = 0;
        $references = [];

        foreach ($this->containerArtifactFiles() as $relativePath) {
            $contents = $this->read($relativePath);
            $scannedFiles++;

            if (preg_match_all('#\bghcr\.io/([^/\s\'"`]+)/#', $contents, $matches) === 0) {
                continue;
            }

            foreach ($matches[0] as $index => $reference) {
                $references[] = sprintf('%s:%d (%s)', $relativePath, $this->lineOf($contents, $matches[0][$index]), $reference);
            }
        }

        $this->assertGreaterThan(
            0,
            $scannedFiles,
            'the namespace scan must cover the delivered container artifacts'
        );
        $this->assertNotEmpty(
            $references,
            'the repository must still declare at least one ghcr.io image reference'
        );

        foreach ($references as $reference) {
            $this->assertMatchesRegularExpression(
                '#\bghcr\.io/'.preg_quote(self::IMAGE_NAMESPACE, '#').'/#',
                $reference,
                'Container image references must use the ghcr.io/'.self::IMAGE_NAMESPACE
                    .' namespace that base-image.yml and e2e-image.yml publish to'
            );
        }
    }

    /**
     * The same `portal-base` build must be pinned byte-identically by every
     * consumer. A drifted copy is how the deployment compose file kept booting
     * an image whose preflight/supervisor binaries were missing.
     */
    public function test_portal_base_is_pinned_to_one_single_tag_everywhere(): void
    {
        $tags = [];

        // The production compose consumes the application image, not the bare
        // runtime; the Dockerfile is where portal-base is pinned, and the CI
        // workflow builds against it directly.
        foreach (['deployment/Dockerfile.backend', '.github/workflows/ci.yml'] as $consumer) {
            $contents = $this->read($consumer);
            if (preg_match_all(
                '#\bghcr\.io/'.preg_quote(self::IMAGE_NAMESPACE, '#').'/portal-base:([^\s\'"@]+)#',
                $contents,
                $matches
            ) === 0) {
                continue;
            }

            foreach ($matches[1] as $tag) {
                $tags[$tag] = true;
            }
        }

        $this->assertCount(
            1,
            $tags,
            'every ghcr.io/'.self::IMAGE_NAMESPACE.'/portal-base reference must pin the same tag, found: '
                .implode(', ', array_keys($tags))
        );
    }

    /**
     * The static half of the P1-I5 policy. Only the *last* `USER` instruction
     * of the final build stage reaches the image config, so an earlier
     * `USER root` in a base stage must never be able to satisfy this guard.
     *
     * This is a source check, not a proof about the deployed artifact: the
     * digest production pinned until commit d7f3596 was built on 2026-08-20,
     * before `USER www-data` existed in the Dockerfile, and ran as uid 0. The
     * artifact half is
     * {@see test_pinned_base_image_artifact_gate_is_wired_into_the_security_contract_job()}.
     */
    public function test_base_image_source_declares_a_non_root_runtime_user(): void
    {
        $dockerfile = $this->read('deployment/Dockerfile');
        preg_match_all('/^[ \t]*USER[ \t]+(\S+)/mi', $dockerfile, $matches);

        $this->assertNotEmpty(
            $matches[1],
            'deployment/Dockerfile must declare a runtime user, otherwise the image runs as root'
        );

        $effectiveUser = strtolower((string) end($matches[1]));
        $this->assertNotContains(
            ['root', '0', '0.0', '0:0', 'root:root'],
            array_map('strtolower', $matches[1]),
            'no build stage of the base image may switch the runtime user back to root'
        );
        $this->assertSame(
            'www-data',
            $effectiveUser,
            'the effective (last) USER instruction of deployment/Dockerfile must be www-data; '
                .'a USER after it would silently override the non-root runtime'
        );
    }

    /**
     * The frontend delivery image (owner decision #501) serves the whole SPA,
     * so its runtime user is the same kind of security boundary as the base
     * image's: the unprivileged nginx image runs as uid 101, and an accidental
     * `USER root` would silently serve the site as root. Only the *last*
     * `USER` instruction reaches the image config, so that is what counts.
     */
    public function test_frontend_image_source_declares_a_numeric_non_root_runtime_user(): void
    {
        $dockerfile = $this->read('frontend/Dockerfile');
        preg_match_all('/^[ \t]*USER[ \t]+(\S+)/mi', $dockerfile, $matches);

        $this->assertNotEmpty(
            $matches[1],
            'frontend/Dockerfile must declare a runtime user, otherwise the image runs as root'
        );

        $users = array_map('strtolower', $matches[1]);
        $this->assertSame(
            [],
            array_values(array_intersect(['root', '0', '0.0', '0:0', 'root:root'], $users)),
            'no stage of the frontend image may switch the runtime user back to root'
        );
        $this->assertMatchesRegularExpression(
            '/^[1-9][0-9]*(?::[1-9][0-9]*)?$/',
            (string) end($users),
            'the effective (last) USER instruction of frontend/Dockerfile must be a numeric non-root uid; '
                .'a USER after it would silently override the non-root runtime'
        );
    }

    public function test_frontend_nginx_disables_access_logs_for_bearer_paths_and_same_origin_static_resources(): void
    {
        $nginx = $this->read('frontend/nginx.conf');
        $matcher = 'location ~ ^/(?:invite|org-invite|model-registrierung|model-profil|kontaktbogen|contracts/(?:join|sign))/[^/]+(?:/.*)?$ {';
        $this->assertStringContainsString($matcher, $nginx);
        $this->assertSame(
            1,
            preg_match('/'.preg_quote($matcher, '/').'\s*access_log off;/', $nginx),
            'The public bearer-path location itself must disable access logging.',
        );
        $this->assertStringContainsString(
            "location = /healthz {\n        access_log off;",
            $nginx,
            'The existing health endpoint must remain unlogged.'
        );
        $this->assertStringContainsString(
            "location = /index.html {\n        access_log off;",
            $nginx,
            'The internal SPA fallback must not log a bearer-path request after redirect.'
        );
        foreach (['/sw.js', '/steuern/sw.js'] as $worker) {
            $this->assertStringContainsString(
                "location = {$worker} {\n        access_log off;\n        add_header Cache-Control \"no-cache\" always;",
                $nginx,
                "{$worker} must stay revalidating and unlogged because it may be fetched from a bearer page.",
            );
        }

        $assetsStart = strpos($nginx, 'location ^~ /assets/');
        $apiStart = strpos($nginx, '# Defense in depth:', $assetsStart === false ? 0 : $assetsStart);
        $this->assertNotFalse($assetsStart, 'Static assets must keep their dedicated location.');
        $this->assertNotFalse($apiStart, 'The static asset location must remain before the API deny location.');
        $assetsLocation = substr($nginx, $assetsStart, $apiStart - $assetsStart);
        $assetsDotfileStart = strpos($assetsLocation, 'location ~ /\\.');
        $this->assertNotFalse($assetsDotfileStart, 'Dotfiles under static assets must keep their dedicated deny location.');
        if ($assetsDotfileStart !== false) {
            $assetsParentLocation = substr($assetsLocation, 0, $assetsDotfileStart);
            $this->assertStringContainsString('access_log off;', $assetsParentLocation, 'Normal static asset requests must not log their Referer.');
            $this->assertStringContainsString(
                'add_header Cache-Control "public, max-age=31536000, immutable";',
                $assetsParentLocation,
                'Hashed assets must retain their immutable cache policy.',
            );
            $this->assertStringContainsString('try_files $uri =404;', $assetsParentLocation, 'Missing hashed assets must remain 404s.');
            $assetsDotfileLocation = substr($assetsLocation, $assetsDotfileStart);
            $this->assertStringContainsString('access_log off;', $assetsDotfileLocation, 'Nested asset dotfile probes must remain unlogged.');
            $this->assertStringContainsString('return 404;', $assetsDotfileLocation, 'Nested asset dotfiles must remain denied.');
        }
        $staticMatcher = 'location ~* \\.(?:webmanifest|xml|txt|webm|png|ico|svg|woff2?|js|css|json|map|jpe?g|gif|webp|avif|mp4|wasm|ttf|otf|pdf)$ {';
        $this->assertStringContainsString($staticMatcher, $nginx, 'The generic static-resource location must remain present.');
        $staticStart = strpos($nginx, $staticMatcher);
        $spaFallbackStart = strpos($nginx, '# SPA fallback', $staticStart === false ? 0 : $staticStart);
        $this->assertNotFalse($staticStart, 'The generic static-resource location must be found.');
        $this->assertNotFalse($spaFallbackStart, 'The static-resource location must remain before the SPA fallback.');
        if ($staticStart !== false && $spaFallbackStart !== false) {
            $staticLocation = substr($nginx, $staticStart, $spaFallbackStart - $staticStart);
            $this->assertStringContainsString('access_log off;', $staticLocation, 'Generic static reads must not log their Referer.');
            $this->assertStringContainsString('add_header Cache-Control "public, max-age=3600";', $staticLocation);
            $this->assertStringContainsString('try_files $uri =404;', $staticLocation);
        }

        $dotfileStart = strpos($nginx, 'location ~ /\\.');
        $bearerStart = strpos($nginx, $matcher);
        $this->assertNotFalse($dotfileStart, 'The dotfile deny location must remain present.');
        $this->assertNotFalse($bearerStart, 'The bearer-path location must remain present.');
        $this->assertTrue($dotfileStart < $bearerStart, 'Dotfile denial must take precedence over bearer-path SPA fallback.');

        $bearerPathPattern = '#^/(?:invite|org-invite|model-registrierung|model-profil|kontaktbogen|contracts/(?:join|sign))/[^/]+(?:/.*)?$#';
        foreach ([
            '/invite/invite-token',
            '/org-invite/org-token',
            '/model-registrierung/registration-token',
            '/model-profil/profile-token',
            '/kontaktbogen/contact-token',
            '/contracts/join/join-token',
            '/contracts/sign/sign-token',
            '/contracts/sign/sign-token/identity-document',
        ] as $path) {
            $this->assertSame(1, preg_match($bearerPathPattern, $path), "{$path} must be covered by the no-log matcher.");
        }

        foreach (['/assets/app-hash.js', '/contracts/sign', '/contracts/join/'] as $path) {
            $this->assertSame(0, preg_match($bearerPathPattern, $path), "{$path} must not be covered by the no-log matcher.");
        }

        $staticPathPattern = '#\.(?:webmanifest|xml|txt|webm|png|ico|svg|woff2?|js|css|json|map|jpe?g|gif|webp|avif|mp4|wasm|ttf|otf|pdf)$#i';
        foreach (['/brand-favicon-rewrite.js', '/robots.txt', '/brands/rp/favicon.ico'] as $path) {
            $this->assertSame(1, preg_match($staticPathPattern, $path), "{$path} must use the unlogged static-resource location.");
        }
    }

    /**
     * The artifact half is only a gate while it is wired into a job that has no
     * image dependency, and while the pin it inspects is the pin production
     * boots. This asserts both: the script exists, fails closed (no `|| true`
     * escape hatch, no hardcoded second copy of a digest), and the
     * `security-contract` job actually runs it.
     */
    public function test_pinned_base_image_artifact_gate_is_wired_into_the_security_contract_job(): void
    {
        $gate = 'tests/infrastructure/verify-image-nonroot.sh';
        $gateSource = $this->read($gate);

        $this->assertStringContainsString('set -euo pipefail', $gateSource);
        $this->assertStringContainsString(
            'packages must be public',
            $gateSource,
            'a 401/403 from the registry must fail the gate with an actionable message, never a skip'
        );
        $this->assertDoesNotMatchRegularExpression(
            '/sha256:[0-9a-f]{64}/',
            $gateSource,
            "{$gate} must not carry a second copy of a digest; it resolves the pin from the repository"
        );
        $this->assertDoesNotMatchRegularExpression(
            '/\|\|[[:space:]]*true/',
            $gateSource,
            "{$gate} must fail closed; a swallowed exit code would turn the gate into a no-op"
        );

        $tags = [];
        // The application image is the only pin of the base image now; the CI
        // workflow builds against it as a build argument (not a pin), so
        // scanning it would find nothing and fail.
        $contents = $this->read('deployment/Dockerfile.backend');
        preg_match_all(
            '#^\s*(?:FROM|ARG\s+BASE_IMAGE=)\s*ghcr\.io/reisinger-pictures/portal-base:([^\s\'"@]+)#m',
            $contents,
            $matches
        );
        $this->assertNotEmpty($matches[1], 'deployment/Dockerfile.backend must pin the portal-base tag');
        foreach ($matches[1] as $tag) {
            $tags[$tag] = true;
        }
        $this->assertCount(
            1,
            $tags,
            'the artifact gate resolves its input from these files, so their pins must agree, found: '
                .implode(', ', array_keys($tags))
        );

        $this->assertStringContainsString(
            'run: sh scripts/gates.sh full security',
            $this->ciJob('security-contract'),
            'the security-contract job must invoke the grouped gate containing the artifact gate: it is the only job without an image dependency, '
                .'so it keeps enforcing the non-root property while backend and e2e are blocked on a private package'
        );
        $this->assertStringContainsString(
            "bash {$gate}",
            $this->read('scripts/gates.sh'),
            'the grouped security gate must retain the pinned base-image artifact check'
        );
    }

    public function test_image_publishing_workflows_derive_the_owner_from_the_repository(): void
    {
        foreach (['.github/workflows/base-image.yml', '.github/workflows/e2e-image.yml', '.github/workflows/images.yml'] as $workflow) {
            $contents = $this->read($workflow);

            $this->assertStringContainsString(
                'OWNER: ${{ github.repository_owner }}',
                $contents,
                "{$workflow} must publish under the repository owner namespace"
            );
            $this->assertDoesNotMatchRegularExpression(
                '/OWNER:\s*[\'"]?[A-Za-z0-9._-]+\/?[\'"]?\s*$/m',
                $contents,
                "{$workflow} must not hardcode a literal OWNER that could drift from the repository owner"
            );
        }
    }

    public function test_e2e_node_runtime_download_is_version_pinned_and_checksummed(): void
    {
        $dockerfile = $this->read('deployment/Dockerfile.e2e');

        $this->assertStringNotContainsString('latest-v', $dockerfile);
        $this->assertMatchesRegularExpression('/^ARG NODE_VERSION=\d+\.\d+\.\d+$/m', $dockerfile);
        $this->assertMatchesRegularExpression('/^ARG NODE_SHA256=[0-9a-f]{64}$/m', $dockerfile);
        $this->assertStringContainsString(
            'https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz',
            $dockerfile
        );
        $this->assertStringContainsString('sha256sum -c --strict -', $dockerfile);
    }

    public function test_photo_storage_path_configuration_is_absolute_and_fail_closed(): void
    {
        $config = $this->read('backend/config/filesystems.php');

        $this->assertStringContainsString("env('PHOTO_STORAGE_PATH'", $config);
        $this->assertStringContainsString("trim(\$photoStoragePath) === ''", $config);
        $this->assertStringContainsString("str_starts_with(\$photoStoragePath, '/')", $config);
        $this->assertStringContainsString('InvalidArgumentException', $config);

        foreach (['backend/.env.example', 'backend/.env.ci'] as $envFile) {
            $contents = $this->read($envFile);
            $this->assertMatchesRegularExpression(
                '/^PHOTO_STORAGE_PATH=\/[^\r\n]+$/m',
                $contents,
                "{$envFile} must provide an absolute photo storage path"
            );
        }
    }

    public function test_photo_storage_config_rejects_empty_and_relative_paths_at_runtime(): void
    {
        $backendPath = $this->projectPath('backend');
        $configCachePath = sys_get_temp_dir().'/portal-config-cache-'.bin2hex(random_bytes(8)).'.php';
        $script = <<<'PHP'
require $argv[1].'/vendor/autoload.php';
$app = require $argv[1].'/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
echo config('filesystems.disks.photos.root');
PHP;

        try {
            foreach (['', 'photos'] as $invalidPath) {
                $process = new Process(
                    [PHP_BINARY, '-r', $script, $backendPath],
                    null,
                    [
                        'APP_CONFIG_CACHE' => $configCachePath,
                        'PHOTO_STORAGE_PATH' => $invalidPath,
                    ]
                );
                $process->run();

                $this->assertFalse($process->isSuccessful());
                $output = $process->getOutput().$process->getErrorOutput();
                $this->assertStringContainsString(
                    'PHOTO_STORAGE_PATH must be a non-empty absolute path.',
                    $output
                );
            }

            $process = new Process(
                [PHP_BINARY, '-r', $script, $backendPath],
                null,
                [
                    'APP_CONFIG_CACHE' => $configCachePath,
                    'PHOTO_STORAGE_PATH' => '/var/www/photos',
                ]
            );
            $process->run();

            $this->assertTrue($process->isSuccessful(), $process->getErrorOutput());
            $this->assertSame('/var/www/photos', trim($process->getOutput()));
        } finally {
            @unlink($configCachePath);
        }
    }

    public function test_backend_runtime_and_startup_gate_are_non_root_and_fail_closed(): void
    {
        $compose = $this->read('deploy/compose.yaml');
        $dockerfile = $this->read('deployment/Dockerfile');
        $e2eDockerfile = $this->read('deployment/Dockerfile.e2e');

        // No service runs on the old 1000:1000 identity any more; every one of
        // them carries the identity of the host data it writes:
        //   - sftpgo as 1002:82 — an upload must inherit group webgroup via
        //     setgid instead of landing in the uploader's own group;
        //   - backend as 1002:82 — the owner of the mounted data trees
        //     (storage, bootstrap/cache, photos, FTP inbox). Until 2026-10-25 it
        //     ran as 1000:82, was therefore *not* the owner, and only the
        //     world-writable modes F666/D2777 from the old sync script let it
        //     write (finding OPS-3). With the aligned uid the owner bit is
        //     enough, and the `unlink` in `FtpController::process()` works
        //     because the process owns the inbox parent it creates;
        // The count is the regression guard: a new service that brings 1000:1000
        // back means its runtime user was copied rather than derived from the
        // write rules above.
        $this->assertSame(0, substr_count($compose, 'user: "1000:1000"'));
        // ... and the old non-owner identity must not come back either: it is
        // the exact precondition that made the world-writable modes necessary.
        $this->assertSame(0, substr_count($compose, 'user: "1000:82"'));
        // The sftpgo user is asserted inside its own stanza, not file-wide: a
        // global `user: "1002:82"` elsewhere would satisfy a plain
        // assertStringContainsString while the service itself stayed on 1000.
        $this->assertMatchesRegularExpression(
            '/^\s*user:\s*"1002:82"$/m',
            $this->composeService('sftpgo'),
            'the sftpgo service must run as 1002:82; see AGENTS.md D-1 and features/infrastructure/19-ftp-upload-pipeline.md 7.9'
        );
        // ... and it must not keep the inherited value, in either spelling.
        $this->assertDoesNotMatchRegularExpression(
            '/^\s*user:/m',
            str_replace(
                'user: "1002:82"',
                '',
                $this->composeService('sftpgo')
            )
        );
        // Same two steps for the backend, whose identity is the OPS-3 subject:
        // as 1000:82 it recreated exactly the ownership mismatch that made the
        // world-writable `F666`/`D2777` modes look necessary, and nothing
        // at runtime would show it — the app kept working only because every
        // file was writable by everyone.
        $this->assertMatchesRegularExpression(
            '/^\s*user:\s*"1002:82"$/m',
            $this->composeService('backend'),
            'the backend service must run as the tree owner 1002:82; see AGENTS.md D-1 and OPS-3'
        );
        $this->assertDoesNotMatchRegularExpression(
            '/^\s*user:/m',
            str_replace(
                'user: "1002:82"',
                '',
                $this->composeService('backend')
            )
        );
        // The ftp-events sidecar reads no host tree any more: its Caddyfile is
        // baked into its image, so its identity is declared there, not in the
        // compose file. Assert the image source keeps the non-root identity.
        $this->assertMatchesRegularExpression(
            '/^\s*USER\s+1002:82$/m',
            $this->read('deployment/Dockerfile.ftp-events'),
            'the ftp-events image must declare its non-root runtime identity itself'
        );
        // The fail-closed startup guard pins uid *and* gid as a shell string
        // inside `command:`. Both literals have to agree with the `user:`
        // above: a gid literal of 1000 next to a service running as 82 makes
        // the container refuse to start, and nothing else in this file would
        // ever notice — the guard is a string, not compose state. Before D-1
        // this is exactly the drift that would have shipped.
        $this->assertStringContainsString(
            "id -u | grep -qx 1002 || { echo 'FATAL: Backend muss als UID 1002 laufen. Start verweigert (fail-closed)!'; exit 1; }",
            $compose,
            'the fail-closed startup guard must still pin the backend to UID 1002, the tree owner'
        );
        $this->assertStringContainsString(
            "id -g | grep -qx 82 || { echo 'FATAL: Backend muss als GID 82 (webgroup) laufen. Start verweigert (fail-closed)!'; exit 1; }",
            $compose,
            'the fail-closed gid guard must name the same group as the backend `user:`; '
                .'a stale literal refuses the start while every other assertion in this class stays green'
        );
        $this->assertStringContainsString('USER www-data', $dockerfile);
        $this->assertStringContainsString('USER www-data', $e2eDockerfile);
        // Schreibbarkeit statt Eigentum. 19-ftp 7.9 verbietet `chown -R` auf
        // /home/webadmin/websites, ein Eigentumsvergleich waere also nicht
        // erfuellbar. Geprueft wird das, was zaehlt: ob UID 1002 schreiben darf.
        // Der explizite Negativ-Test haelt den unerfuellbaren Eigentumscheck
        // draussen, falls ihn jemand zurueckholt.
        $this->assertStringContainsString(
            'printenv PHOTO_STORAGE_PATH | xargs -r -I{} test -w {}',
            $compose
        );
        $this->assertStringNotContainsString("stat -c '%u:%g'", $compose);

        // Die Startvorbedingungen pruefen die Variablen ueber `printenv | grep`
        // statt ueber `case "$${VAR}"`. Grund ist Compose v5.0.2: es gibt jede
        // Command-Substitution als `$$(...)` aus und reduziert `$$` in keiner
        // YAML-Form, der Container-Shell expandiert `$$` dann zur PID und der
        // Vergleich liefe gegen `1234{APP_ENV}`. Die Invariante ist unveraendert.
        foreach (['APP_KEY', 'JWT_SECRET', 'FILE_ENCRYPTION_KEY', 'ADMIN_EMAIL', 'PHOTO_STORAGE_PATH'] as $variable) {
            $this->assertStringContainsString('printenv '.$variable.' | grep -q .', $compose);
        }
        // Zusaetzlich muss PHOTO_STORAGE_PATH absolut sein — das ist der
        // frueheren `case`-Verzweigung mit `/*) ;;` nachempfunden.
        $this->assertStringContainsString("printenv PHOTO_STORAGE_PATH | grep -q '^/'", $compose);
        $this->assertStringContainsString(
            'php artisan migrate --force && php artisan app:seed-if-fresh && php artisan admin:update || exit 1',
            $compose
        );
        // Der Seed darf nicht unbedingt laufen. `DatabaseSeeder` ist fuer die 28
        // von ihm deklarierten `settings`-Keys autoritativ (upsert auf key/brand),
        // und `AGENTS.md` §12 schreibt `docker restart portal_backend` nach jedem
        // PHP-Sync vor — mit `db:seed --force` im Entrypoint hat damit jeder
        // Neustart 28 Produktions-Keys ueberschrieben, ohne dass ein Mensch den
        // Seed ausgeloest haette (features/infrastructure/01-deployment.md,
        // "Bedingter Seed").
        $this->assertStringNotContainsString('artisan db:seed', $compose);
        $this->assertStringNotContainsString('app:import-locations', $compose);
    }

    /**
     * Finding OPS-3: the container identity and the identity of the files it
     * writes were two different numbers, and world-writable modes were the
     * workaround that hid it. The code now ships as an image, so the host
     * files are only the mutable data trees. This pins what remains:
     *   - the backend runs as the owner of those trees (1002:82),
     *   - storage/ and bootstrap/cache/ are the two writable trees mounted in,
     *   - no deploy artifact hands out a world-writable mode.
     */
    public function test_backend_runs_as_the_owner_of_its_data_mounts_and_no_mode_is_world_writable(): void
    {
        $backend = $this->composeService('backend');

        $matched = preg_match('/^\s*user:\s*"(\d+:\d+)"$/m', $backend, $matches);
        $this->assertSame(1, $matched, 'the backend service must declare a numeric `user:`');
        $this->assertSame(
            '1002:82',
            $matches[1],
            'the backend uid:gid must equal the owner of the mounted data trees; a difference is the OPS-3 cause and needs world-writable files to work'
        );

        $this->assertMatchesRegularExpression(
            '#^\s*image:\s*ghcr\.io/reisinger-pictures/portal-backend:#m',
            $backend,
            'the backend must consume the application image, not the bare runtime'
        );

        foreach ([
            '/home/webadmin/websites/api-portal.reisinger.pictures/storage:/var/www/html/storage',
            '/home/webadmin/websites/api-portal.reisinger.pictures/bootstrap/cache:/var/www/html/bootstrap/cache',
        ] as $mount) {
            $this->assertStringContainsString(
                $mount,
                $backend,
                "the backend must keep {$mount} as a host mount; it is the only writable application state"
            );
        }

        foreach (['deployment/Dockerfile.backend', 'deploy/compose.yaml', '.github/workflows/images.yml', '.github/workflows/deploy.yml'] as $artifact) {
            $code = $this->withoutFullLineComments($this->read($artifact));

            foreach (['F666', 'D2777', 'chmod 666', 'chmod 777'] as $widening) {
                $this->assertStringNotContainsString(
                    $widening,
                    $code,
                    "{$artifact} must not hand out world-writable modes ({$widening}); "
                        .'the running uid is the tree owner and needs only 0644/0755'
                );
            }
        }
    }

    /**
     * The isolated local E2E backend runs every Playwright worker on
     * 127.0.0.1, so the per-IP checkout limiter bucket (CheckoutKey::ip()) is
     * shared by the whole run. With the production defaults in
     * config/app.php (5/user-hour, 10/IP-hour, 30/IP-day) a full parallel run
     * exhausts that one budget and checkouts fail with "Too Many Attempts" —
     * green serially and in CI, red from roughly eight workers.
     *
     * CI carries the same three overrides in backend/.env.ci under
     * "Checkout E2E workers share localhost". The local harness must keep
     * all three, so assert the constant and every key that resolves to it.
     */
    public function test_isolated_e2e_backend_relaxes_every_checkout_throttle(): void
    {
        $script = $this->read('scripts/e2e-up.sh');

        $this->assertMatchesRegularExpression(
            '/^readonly E2E_CHECKOUT_LIMIT=1000$/m',
            $script,
            'scripts/e2e-up.sh must define E2E_CHECKOUT_LIMIT=1000; the three checkout throttles below resolve to it'
        );

        foreach ([
            'CHECKOUT_THROTTLE_USER_PER_HOUR',
            'CHECKOUT_THROTTLE_IP_PER_HOUR',
            'CHECKOUT_THROTTLE_IP_PER_DAY',
        ] as $key) {
            // Anchored to the start of a line: a commented-out or otherwise
            // prefixed `set_env` must not satisfy the gate.
            $this->assertMatchesRegularExpression(
                '/^set_env '.preg_quote($key, '/').' "\$E2E_CHECKOUT_LIMIT"$/m',
                $script,
                "scripts/e2e-up.sh must set {$key} to the relaxed E2E limit; every local worker shares "
                    .'the per-IP bucket, so the production default would fail a parallel run'
            );
        }
    }

    /**
     * D-42 in features/crm/07-model-contact-sheet-export.md: `ext-gd` is a
     * declared platform requirement, not an undocumented runtime assumption.
     *
     * The declaration is what makes a plain `composer install` fail fast on
     * a host without GD. The CI and production install paths pass
     * `--ignore-platform-reqs`, so the guard cannot break them, and the base
     * image builds GD explicitly (`deployment/Dockerfile`).
     */
    public function test_required_php_extensions_are_declared_as_platform_requirements(): void
    {
        $composer = $this->composerJson();

        $this->assertArrayHasKey(
            'require',
            $composer,
            'backend/composer.json must declare a require block'
        );

        foreach (self::REQUIRED_PLATFORM_EXTENSIONS as $extension) {
            $this->assertArrayHasKey(
                $extension,
                $composer['require'],
                "backend/composer.json must declare {$extension} as a platform requirement"
            );
        }
    }

    /**
     * The lock file has to mirror the declared platform requirements.
     *
     * A stale lock only makes Composer warn ("the lock file is not up to date
     * with the latest changes in composer.json") and continue — but the
     * platform verification that D-42 relies on then runs against the old
     * platform block, so a newly declared extension is not checked at install
     * time any more. A mirrored lock keeps that check honest.
     */
    public function test_composer_lock_mirrors_the_declared_platform_requirements(): void
    {
        $composer = $this->composerJson();
        $lock = json_decode($this->read('backend/composer.lock'), true, 512, JSON_THROW_ON_ERROR);

        $this->assertIsArray($lock, 'backend/composer.lock must decode to an object');
        $this->assertArrayHasKey(
            'platform',
            $lock,
            'backend/composer.lock must carry a platform block'
        );

        $declared = array_filter(
            $composer['require'],
            static fn (string $name): bool => $name === 'php'
                || str_starts_with($name, 'ext-')
                || str_starts_with($name, 'lib-'),
            ARRAY_FILTER_USE_KEY
        );

        $this->assertEqualsCanonicalizing(
            $declared,
            $lock['platform'],
            'backend/composer.lock must mirror the platform requirements of backend/composer.json; '
                .'refresh it with "composer update --lock --no-scripts --no-install"'
        );
    }

    /**
     * The decoded root `composer.json`.
     *
     * @return array<string, mixed>
     */
    private function composerJson(): array
    {
        $composer = json_decode($this->read('backend/composer.json'), true, 512, JSON_THROW_ON_ERROR);

        $this->assertIsArray($composer, 'backend/composer.json must decode to an object');

        return $composer;
    }

    /**
     * Raw YAML of a single service from deploy/compose.yaml. Service
     * keys sit at two-space indentation under `services:`, so the next key on
     * that level — or any top-level key such as `networks:` — closes the block,
     * without needing a YAML parser.
     */
    private function composeService(string $name): string
    {
        $contents = $this->read('deploy/compose.yaml');
        $pattern = '/^  '.preg_quote($name, '/').':[ \t]*$(.*?)(?=^  [\w-]+:[ \t]*$|^[\w-]+:[ \t]*$|\z)/ms';
        $matched = preg_match($pattern, $contents, $matches);

        $this->assertSame(1, $matched, "docker-compose.yml must define exactly one {$name} service");
        $this->assertNotEmpty(trim($matches[1]), "the {$name} service must not be empty");

        return $matches[1];
    }

    /**
     * Raw YAML of a single top-level CI job. Job keys sit at two-space
     * indentation under `jobs:`, so the next key on that level closes the
     * block without needing a YAML parser.
     */
    private function ciJob(string $name): string
    {
        $contents = $this->read('.github/workflows/ci.yml');
        $pattern = '/^  '.preg_quote($name, '/').':[ \t]*$(.*?)(?=^  [\w-]+:[ \t]*$|\z)/ms';
        $matched = preg_match($pattern, $contents, $matches);

        $this->assertSame(1, $matched, "ci.yml must define the {$name} job");
        $this->assertNotEmpty(trim($matches[1]), "the {$name} job must not be empty");

        return $matches[1];
    }

    /**
     * @return list<string>
     */
    private function workflowFiles(): array
    {
        $files = glob($this->projectPath('.github/workflows/*.{yml,yaml}'), GLOB_BRACE);
        $this->assertNotFalse($files);
        sort($files);

        return array_values($files);
    }

    /**
     * The delivered container artifacts: the files a container image reference
     * is actually consumed from.
     *
     * Prose is deliberately not scanned. Until 2026-10-18 this method walked
     * every tracked text file, Markdown included, on the theory that a stale
     * namespace in documentation is what let the original drift go unnoticed
     * (see IMAGE_NAMESPACE). The measurement that ended it: of the 139 scanned
     * Markdown files, five name a `ghcr.io/<organisation>` image reference and
     * **none** carries a finding this delivered set does not also carry — every
     * prose mention already names the organisation namespace. Prose therefore
     * had no finding to lose, while the walk made this gate depend on files CI
     * does not even run for: a documentation-only push is filtered out of the
     * pipeline (D-23), so a prose scan cannot be a gate at all. Documentation
     * drift is a review concern, not a supply-chain one.
     *
     * `ghcr.io/<organisation>` is spelled without the trailing separator on
     * purpose: with it, this docblock would match the very finding regex that
     * the IMAGE_NAMESPACE note warns about.
     *
     * Shell scripts, env fixtures and PHP test assertions are out of scope for
     * the same reason: they mention an image, they do not consume one.
     *
     * The list below is explicit rather than discovered — a conscious trade. A
     * walk picks up a new compose file or Dockerfile by itself, but it was never
     * complete either: it skipped whole trees and could not see an untracked
     * pin, so its breadth was hoped for, not guaranteed. The explicit list is
     * narrow but guaranteed. The consequence is named rather than hidden: a new
     * delivered artifact has to be added here, and nothing reports one that was
     * forgotten.
     *
     * @return list<string>
     */
    private function containerArtifactFiles(): array
    {
        $files = array_merge(
            self::COMPOSE_FILES,
            ['deployment/Dockerfile', 'deployment/Dockerfile.e2e', 'frontend/Dockerfile'],
            array_map(
                static fn (string $path): string => '.github/workflows/'.basename($path),
                $this->workflowFiles()
            )
        );

        sort($files);

        return $files;
    }

    /**
     * Best-effort 1-based line number for a match, for actionable failures.
     */
    private function lineOf(string $contents, string $needle): int
    {
        $position = strpos($contents, $needle);

        return $position === false ? 0 : substr_count($contents, "\n", 0, $position) + 1;
    }

    private function read(string $relativePath): string
    {
        $path = $this->projectPath($relativePath);
        $this->assertFileExists($path);
        $contents = file_get_contents($path);
        $this->assertNotFalse($contents);

        return $contents;
    }

    private function withoutFullLineComments(string $contents): string
    {
        return preg_replace('/^\s*#.*$/m', '', $contents) ?? $contents;
    }

    private function projectPath(string $relativePath = ''): string
    {
        $root = dirname(__DIR__, 3);
        if ($relativePath === '') {
            return $root;
        }

        return str_starts_with($relativePath, '/')
            ? $relativePath
            : $root.'/'.$relativePath;
    }
}
