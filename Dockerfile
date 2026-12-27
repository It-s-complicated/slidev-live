FROM docker.io/library/node:26-trixie-slim AS deps
WORKDIR /app
RUN npm install --global --ignore-scripts pnpm@12.15.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/structured-poc/package.json apps/structured-poc/
RUN mkdir -p .agents/skills && pnpm install --frozen-lockfile --ignore-scripts --prod=false

FROM docker.io/library/node:26-trixie-slim AS blood-builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    binutils=2.* build-essential=12.* ca-certificates=20* clang=1:19.* \
    curl=8.* git=1:2.* lld=1:19.* \
    && rm -rf /var/lib/apt/lists/*
COPY blood/ blood/
# railpack-build installs the pinned compiler. Only the compiler host needs v3.
RUN BLOOD_CPU=generic sh blood/scripts/railpack-build.sh
# Check both ELF requirements and actual instructions. Keep tool failures fatal.
# Skip objdump prefixes. F16C uses v* mnemonics. TZCNT also works as REP BSF on older CPUs.
RUN readelf -n blood/target/live > notes && \
    awk '/x86-64-v[34]/ { print; exit 1 }' notes && \
    objdump -d --no-show-raw-insn blood/target/live > disassembly && \
    awk '$1 ~ /^[[:xdigit:]]+:$/ { \
        i = 2; \
        while ($i ~ /^(addr[0-9]+|data[0-9]+|lock|rep(e|ne|z|nz)?|rex([.][WRXB]+)?|[cdefgs]s|bnd|notrack|xacquire|xrelease)$/) i++; \
        if ($i ~ /^v/ || $i ~ /^(andn|bextr|blsi|blsmsk|blsr|bzhi|mulx|pdep|pext|rorx|sarx|shlx|shrx|movbe|lzcnt|f16c)$/) { print; exit 1 } \
    }' disassembly && \
    rm notes disassembly

FROM docker.io/library/node:26-trixie-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates=20* curl=8.* \
    && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules node_modules/
COPY --from=deps /app/apps/structured-poc/node_modules apps/structured-poc/node_modules/
COPY package.json pnpm-workspace.yaml ./
COPY apps/source-poc/preview-policy.mjs apps/source-poc/
COPY apps/structured-poc/fixtures/ apps/structured-poc/fixtures/
COPY --from=blood-builder /app/blood/target/live blood/target/
COPY blood/pkg/web/editor.css blood/pkg/web/editor.js blood/pkg/web/
COPY blood/scripts/start.sh blood/scripts/supervise.mjs blood/scripts/resource-log.mjs blood/scripts/preview-proxy.mjs \
    blood/scripts/slidev-runner.mjs blood/scripts/slidev-workspace.mjs \
    blood/scripts/slidev-build.mjs blood/scripts/build-lifetime.mjs \
    blood/scripts/s3-helper.mjs pnpm-lock.yaml blood/scripts/
ENV NODE_ENV=production \
    PORT=3040 \
    DATA_DIR=/data/authority \
    ARTIFACTS_DIR=/data/artifacts \
    PREVIEW_PORT_START=3100 \
    PREVIEW_PORT_END=3119 \
    DEFAULT_DECK=welcome
EXPOSE 3040 3041
STOPSIGNAL SIGTERM
CMD ["sh", "blood/scripts/start.sh"]
