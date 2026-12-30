# PHP Version (tag pins the minor series; digest pins would freeze to one build
# and need manual updates per patch release)
ARG PHP_VERSION=8.6
FROM php:${PHP_VERSION}-fpm

# Runtime identity. The image's own user is www-data 1000:1000 (the CI and E2E
# jobs override it with `--user root` for the mounted workspace). Production
# does not use it: deploy/compose.yaml runs every service that writes
# the website tree as `user: "1002:82"` (D-1 in
# features/infrastructure/19-ftp-upload-pipeline.md), which overrides this
# build-time identity.
#
# No passwd entry for 1002 is needed, and none is created here on purpose:
#   - php-fpm resolves the pool's `user`/`group` only while running as root
#     (fpm_unix.c: "the 'user' directive is ignored when FPM is not running as
#     root"); this container never is, so it runs as the current uid either way;
#   - Laravel and the backend commands never call getpwuid/posix_getpwuid, and
#     `id -u`/`id -g` in the start guard compare numbers, not names;
#   - sftpgo and the ftp-events sidecar already run as 1002:82 from images that
#     have no such entry, and both work in production.
# Adding an entry would be an untested second identity source; the numeric
# `user:` in compose stays the single one.
ARG RUNTIME_UID=1000
ARG RUNTIME_GID=1000

# Pinned German tessdata_best model: the apt package's `fast` model is weaker on
# small identity-document rasters. The checksum makes the build fail closed on
# any download corruption or upstream change.
ARG TESSDATA_BEST_DEU_URL=https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/e12c65a915945e4c28e237a9b52bc4a8f39a0cec/deu.traineddata
ARG TESSDATA_BEST_DEU_SHA256=8407331d6aa0229dc927685c01a7938fc5a641d1a9524f74838cdac599f0d06e

# Tesseract's OpenMP threads otherwise scale with host CPU count and inflate
# peak RAM in small containers; cap them for fpm, workers and CLI alike.
ENV OMP_THREAD_LIMIT=1

# System dependencies & PHP extensions (GD, curl for pinned tessdata download,
# ExifTool, ImageMagick CLI, Tesseract with German tessdata_best language data
# for advisory receipt/identity OCR, poppler's pdftoppm for PDF rasterisation —
# Debian's ImageMagick policy disables the PDF coder, so ImageMagick must not be
# used for it — Zip, Intl, DB driver)
RUN apt-get update && apt-get install -y \
    curl \
    libicu-dev \
    libonig-dev \
    libfreetype6-dev \
    libjpeg62-turbo-dev \
    libpng-dev \
    libwebp-dev \
    libzip-dev \
    libpq-dev \
    libimage-exiftool-perl \
    imagemagick \
    fonts-dejavu-core \
    poppler-utils \
    tesseract-ocr \
    tesseract-ocr-deu \
    --no-install-recommends \
    && DEU_TESSDATA="$(find /usr/share/tesseract-ocr -name deu.traineddata -print -quit)" \
    && test -n "${DEU_TESSDATA}" \
    && curl --fail --silent --show-error --location --connect-timeout 15 --max-time 120 --retry 3 --retry-delay 2 "${TESSDATA_BEST_DEU_URL}" -o /tmp/deu.traineddata \
    && echo "${TESSDATA_BEST_DEU_SHA256}  /tmp/deu.traineddata" | sha256sum -c --strict - \
    && mv /tmp/deu.traineddata "${DEU_TESSDATA}" \
    && docker-php-ext-configure intl \
    && docker-php-ext-configure gd --with-freetype --with-jpeg --with-webp \
    && docker-php-ext-install -j$(nproc) intl gd zip exif pdo_mysql pdo_pgsql pcntl bcmath mbstring \
    && rm -r /var/lib/apt/lists/* \
    && groupmod --gid "${RUNTIME_GID}" www-data \
    && usermod --uid "${RUNTIME_UID}" --gid "${RUNTIME_GID}" www-data

# Native bloodpdf CLI: the sole PDF rendering engine on this branch (no dompdf
# fallback). Pinned to a single release + SHA256; DejaVu Sans is embedded via
# --font so user-supplied characters outside Windows-1252 are not corrupted.
ARG BLOODPDF_VERSION=1.5.3
ARG BLOODPDF_LINUX_X86_64_SHA256=35113be40c17fdc7aa948957e74ca76aff45c32d95fa3bf7b89d3274a2558641
ARG BLOODPDF_LINUX_X86_64_BINARY_SHA256=41784a2497413eb117e86cb46489885f1d15d55379ad8513fc2ccd97b91e9c3c
ARG DEJAVU_SANS_SHA256=57f73e11f51999432bf7ab22ce55b6f945d5eca1bf824404cfa9ec2e3718c84e
RUN curl --fail --silent --show-error --location --connect-timeout 15 --max-time 120 --retry 3 --retry-delay 2 \
        "https://github.com/ilyasakin/bloodpdf/releases/download/v${BLOODPDF_VERSION}/bloodpdf-v${BLOODPDF_VERSION}-linux-x86_64.tar.gz" \
        -o /tmp/bloodpdf.tar.gz \
    && echo "${BLOODPDF_LINUX_X86_64_SHA256}  /tmp/bloodpdf.tar.gz" | sha256sum -c --strict - \
    && tar -xzf /tmp/bloodpdf.tar.gz -C /usr/local/bin bloodpdf \
    && chmod 0755 /usr/local/bin/bloodpdf \
    && rm -f /tmp/bloodpdf.tar.gz \
    && echo "${BLOODPDF_LINUX_X86_64_BINARY_SHA256}  /usr/local/bin/bloodpdf" | sha256sum -c --strict - \
    && echo "${DEJAVU_SANS_SHA256}  /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf" | sha256sum -c --strict -

WORKDIR /var/www/html
COPY backend-supervisor.sh /usr/local/bin/portal-backend-supervisor
COPY validate-production-env.sh /usr/local/bin/validate-production-env
COPY wait-for-selected-database.sh /usr/local/bin/portal-wait-for-selected-database
RUN chmod 0755 /usr/local/bin/portal-backend-supervisor /usr/local/bin/validate-production-env \
        /usr/local/bin/portal-wait-for-selected-database \
    && mkdir -p /var/www/photos /var/www/ftp \
    && chown -R www-data:www-data /var/www/html /var/www/photos /var/www/ftp

# PHP Config (higher limits for image-intensive apps)
RUN echo "memory_limit = 1024M" > /usr/local/etc/php/conf.d/php-base.ini \
    && echo "upload_max_filesize = 64M" >> /usr/local/etc/php/conf.d/php-base.ini \
    && echo "post_max_size = 64M" >> /usr/local/etc/php/conf.d/php-base.ini \
    && echo "max_execution_time = 600" >> /usr/local/etc/php/conf.d/php-base.ini \
    && echo "session.upload_progress.enabled = Off" >> /usr/local/etc/php/conf.d/php-base.ini

# PHP-FPM, Artisan, queue workers and scheduler all share the non-root identity.
USER www-data
