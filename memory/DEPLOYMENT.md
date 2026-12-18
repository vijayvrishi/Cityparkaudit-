# CityPark Audit — Deployment Spec & Infrastructure Reference

Live production deployment on AWS (account `516887748193`, region `ap-south-1`) + MongoDB Atlas.
No custom domain wired up yet — using default AWS/S3 URLs.

## Live URLs

| Component | URL |
|---|---|
| Frontend (web, HTTPS - use this one) | https://de4rf40r5r3h7.cloudfront.net |
| Frontend (web, HTTP, origin - S3 direct, no service worker/push) | http://citypark-audit-frontend-516887748193-ap-south-1.s3-website.ap-south-1.amazonaws.com |
| Backend API | https://ub8pyznzb7.execute-api.ap-south-1.amazonaws.com |

Push notifications (and PWA installability) **require the HTTPS CloudFront URL**. Browsers refuse
to register a service worker on a non-secure origin except `localhost` - the plain S3 URL can never
support push, install prompts, or offline caching regardless of anything else. See Gotcha #7.

Actual secret values (passwords, keys, connection strings) are **not** in this file or in git —
see the separate credentials note delivered directly to the account owner. This file only
documents *structure*: resource names, IDs, and how to change things.

## Pending deploys (committed to git, not yet live)

Whenever a session has no real AWS CLI credentials (fresh containers start with
`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` literally set to the placeholder string
`"proxy-injected"` until the account owner supplies real ones), code changes get committed and
pushed but can't be redeployed. **Use the AWS MCP connector (`AWS_MCP` tools) instead of the AWS
CLI when it's available in a session** — it authenticates independently of those env vars and
worked when the CLI env vars were still placeholders (Dec 2026). Check this list against what's
actually live before assuming a backend change is in effect:

- None outstanding as of Dec 2026 — the 60-day audit-purge job and the Meeting Minutes feature
  (below) are both deployed. The first live run of the purge job deleted 2,400 completed audits
  over 60 days old - that backlog was almost certainly the main contributor to the earlier
  MongoDB-storage-full outage (Gotcha #15).

---

## Architecture

```
Browser
  │
  ├── GET/static assets ──────────────► S3 static website hosting
  │                                     bucket: citypark-audit-frontend-516887748193-ap-south-1
  │                                     (Expo web export, built via `npm run export:web`,
  │                                      which also injects PWA <head> tags - see Gotcha #6)
  │
  └── fetch('EXPO_PUBLIC_BACKEND_URL/api/...')
                │
                ▼
      API Gateway HTTP API (ub8pyznzb7)
      route: $default  →  AWS_PROXY integration  →  Lambda
                │
                ▼
      Lambda function: citypark-audit-backend
      runtime: python3.11, handler: lambda_handler.handler
      (backend/lambda_handler.py wraps backend/server.py's FastAPI app with Mangum)
                │
                ▼
      MongoDB Atlas — cluster0.ssbdzsy.mongodb.net
      db: citypark_audit, user: Citypark_app

      (Gemini API called directly from Lambda for POST /api/audits/{id}/summary,
       not through any AWS service — needs GEMINI_API_KEY env var)
```

`backend/server.py` is the single source of truth for the API and is shared by two possible
deployment paths:
- **Lambda + API Gateway** (what's live now) via `backend/lambda_handler.py`
- **Docker + App Runner/ECS** (built, not currently deployed — see "Alternate Docker path" below)

---

## AWS resource inventory

| Resource | Name / ID | ARN | Purpose |
|---|---|---|---|
| Lambda function | `citypark-audit-backend` | `arn:aws:lambda:ap-south-1:516887748193:function:citypark-audit-backend` | Runs the FastAPI backend |
| IAM role (Lambda exec) | `citypark-audit-lambda-role` | `arn:aws:iam::516887748193:role/citypark-audit-lambda-role` | Lambda execution role; has `AWSLambdaBasicExecutionRole` (CloudWatch Logs only) |
| API Gateway HTTP API | `ub8pyznzb7` | `arn:aws:execute-api:ap-south-1:516887748193:ub8pyznzb7` | Public HTTPS entrypoint, `$default` route → Lambda proxy, payload format v2.0 |
| Lambda permission | statement id `apigw-invoke-v2` | — | Grants `ub8pyznzb7/*` permission to invoke the Lambda. **Must use HTTP-API-style source ARN** (`{api-id}/*`), not the REST-API `{api-id}/*/*/{proxy+}` pattern — the latter silently fails to authorize (see Gotchas) |
| S3 bucket (frontend) | `citypark-audit-frontend-516887748193-ap-south-1` | `arn:aws:s3:::citypark-audit-frontend-516887748193-ap-south-1` | Static website hosting for the Expo web build; public-read bucket policy, `index.html` as both index and error document (SPA routing) |
| S3 bucket (source/build artifacts) | `citypark-audit-src-516887748193-ap-south-1` | `arn:aws:s3:::citypark-audit-src-516887748193-ap-south-1` | Holds `backend-src.zip` (CodeBuild source), `buildspec.yml`, `lambda-backend.zip` (Lambda deployment package) — private |
| ECR repository | `citypark-audit-backend` | `arn:aws:ecr:ap-south-1:516887748193:repository/citypark-audit-backend` | Docker image for the alternate App Runner/ECS path (built successfully, image tag `latest`) |
| CodeBuild project | `citypark-audit-backend-build` | `arn:aws:codebuild:ap-south-1:516887748193:project/citypark-audit-backend-build` | Builds `backend/Dockerfile` and pushes to ECR (used because this dev sandbox can't pull Docker Hub images directly) |
| IAM role (CodeBuild) | `citypark-audit-codebuild-role` | `arn:aws:iam::516887748193:role/citypark-audit-codebuild-role` | CodeBuild service role: CloudWatch Logs, S3 read on the source bucket, ECR push |
| IAM role (App Runner, unused) | `citypark-audit-apprunner-ecr-access` | `arn:aws:iam::516887748193:role/citypark-audit-apprunner-ecr-access` | Created for App Runner's ECR access; App Runner itself was blocked by a new-account restriction, so this role is provisioned but has no attached service — safe to delete or reuse later |
| Lambda function | `citypark-audit-notifier` | `arn:aws:lambda:ap-south-1:516887748193:function:citypark-audit-notifier` | Standalone function (not FastAPI/Mangum) — checks for schedules due today and overdue action items, sends web push for each. `backend/notifier/notifier.py` |
| IAM role (notifier exec) | `citypark-audit-notifier-role` | `arn:aws:iam::516887748193:role/citypark-audit-notifier-role` | `AWSLambdaBasicExecutionRole` only (CloudWatch Logs) |
| EventBridge rule | `citypark-audit-notifier-hourly` | `arn:aws:events:ap-south-1:516887748193:rule/citypark-audit-notifier-hourly` | `rate(1 hour)` — invokes `citypark-audit-notifier` directly (not through API Gateway) |
| Lambda permission | statement id `eventbridge-invoke` | — | Grants the EventBridge rule above permission to invoke `citypark-audit-notifier` |
| CloudFront distribution | `E1W7WX24ARJYJY` (`de4rf40r5r3h7.cloudfront.net`) | `arn:aws:cloudfront::516887748193:distribution/E1W7WX24ARJYJY` | HTTPS front for the S3 static site — required for the service worker/push notifications/PWA install to work at all (browsers refuse service workers on plain HTTP). Custom origin = the S3 **website** endpoint (not the S3 REST endpoint) over `http-only`, since that's what preserves the `index.html`-as-error-document SPA-routing fallback; CloudFront itself terminates HTTPS for the viewer using the default `*.cloudfront.net` certificate (no ACM/custom domain needed). Cache policy: managed `CachingOptimized` (respects the origin's own `Cache-Control` headers, see the frontend deploy runbook) |

### MongoDB Atlas

| Field | Value |
|---|---|
| Cluster host | `cluster0.ssbdzsy.mongodb.net` |
| Database name | `citypark_audit` |
| Database user | `Citypark_app` (created under Atlas → Security → Database Access, role "Read and write to any database") |
| Network access | `0.0.0.0/0` allowed (Atlas → Security → Network Access) — required since Lambda has no static IP |

### Lambda environment variables

Set via `aws lambda update-function-configuration --function-name citypark-audit-backend --environment ...`.
Names only — see the separate credentials handoff for values.

| Variable | Notes |
|---|---|
| `MONGO_URL` | Full `mongodb+srv://` connection string including credentials |
| `DB_NAME` | `citypark_audit` |
| `JWT_SECRET` | Random 64-hex-char string, generated for this deployment |
| `ADMIN_EMAIL` | `admin@cityparkhotel.in` |
| `ADMIN_PASSWORD` | Seeded admin password — change after first login |
| `CORS_ORIGINS` | Currently `*` (open) — tighten to the real frontend origin once a custom domain is set |
| `STAFF_EMAIL_DOMAIN` | `cityparkhotel.in` — restricts self-registration |
| `GEMINI_API_KEY` | Google AI Studio key for the AI audit-summary feature (model `gemini-3-flash-preview`) |
| `VAPID_PUBLIC_KEY` | Web Push VAPID public key (base64url, uncompressed EC point) — also readable via `GET /api/notifications/vapid-public-key` |
| `VAPID_PRIVATE_KEY` | Web Push VAPID private key, PEM format. Also required on `citypark-audit-notifier` (same value) |
| `VAPID_SUBJECT` | `mailto:admin@cityparkhotel.in` — required by the Web Push spec, sent as the VAPID `sub` claim |

`citypark-audit-notifier`'s environment only needs `MONGO_URL`, `DB_NAME`, `VAPID_PRIVATE_KEY`,
`VAPID_SUBJECT` (no JWT/admin/CORS vars — it's not an HTTP API).

---

## Runbooks

### Update backend code and redeploy

The Lambda deployment package is a zip of `backend/server.py` + `backend/lambda_handler.py` +
all pip dependencies, built for the `manylinux2014_x86_64` / Python 3.11 platform tag (must
match Lambda's runtime glibc — see Gotchas).

```bash
# from a clean directory
mkdir lambda_pkg && cd lambda_pkg
pip install -q \
  --platform manylinux2014_x86_64 --implementation cp --python-version 3.11 \
  --only-binary=:all: --target . \
  mangum==0.17.0 fastapi==0.110.1 motor==3.3.1 pymongo==4.6.3 bcrypt==4.1.3 \
  PyJWT==2.13.0 python-dotenv==1.2.2 pydantic==2.13.4 pydantic-core starlette==0.37.2 \
  python-multipart==0.0.32 email-validator==2.3.0 dnspython google-genai==2.10.0 \
  aiohttp cryptography==49.0.0

# http_ece only ships as an sdist on PyPI (no wheel at all) - safe to build from source
# since it's pure Python, but it means it can't go through the --only-binary install above
pip install -q --target . --no-deps http_ece==1.2.1 pywebpush==2.3.0 py-vapid==1.9.4
pip install -q --platform manylinux2014_x86_64 --implementation cp --python-version 3.11 \
  --only-binary=:all: --target . requests typing_extensions

# If http_ece's sdist build fails (modern setuptools dropped the legacy `install_layout`
# attribute its old-style setup.py relies on - see Gotcha below), it's pure Python: download
# the sdist, extract it, and `cp -r` the inner `http_ece/` package directly into this dir
# instead of letting pip build it.

cp ../backend/server.py ../backend/lambda_handler.py .
zip -qr ../lambda-backend.zip . -x "__pycache__/*" -x "*.pyc"
cd ..

aws s3 cp lambda-backend.zip s3://citypark-audit-src-516887748193-ap-south-1/lambda-backend.zip
aws lambda update-function-code --function-name citypark-audit-backend \
  --s3-bucket citypark-audit-src-516887748193-ap-south-1 --s3-key lambda-backend.zip \
  --region ap-south-1
```

### Update frontend and redeploy

```bash
cd frontend
# frontend/.env.production should already have:
#   EXPO_PUBLIC_BACKEND_URL=https://ub8pyznzb7.execute-api.ap-south-1.amazonaws.com
# frontend/.env must NOT exist (see Gotcha #11) - if it does, delete it:
rm -f .env
# Metro caches the resolved env value per bundle, so a stale cache can keep baking in an old
# URL even after fixing the .env files above (see Gotcha #11) - when in doubt, clear it:
rm -rf .metro-cache node_modules/.cache dist
EXPO_OFFLINE=1 npm run export:web   # = expo export --platform web + inject-pwa-head.js
# Sanity check before deploying - the bundle must reference execute-api, never localhost:
grep -o '_expo/static/js/web/[a-zA-Z0-9.]*\.js' dist/index.html
grep -c "execute-api" dist/_expo/static/js/web/entry-*.js   # must be >=1
grep -c "localhost" dist/_expo/static/js/web/entry-*.js     # must be 0

BUCKET=citypark-audit-frontend-516887748193-ap-south-1
# Long-cache the hashed/static assets...
aws s3 sync dist "s3://$BUCKET" --region ap-south-1 --delete \
  --cache-control "public, max-age=31536000, immutable" \
  --exclude "index.html" --exclude "manifest.webmanifest" --exclude "sw.js"
# ...but index.html/manifest/sw.js must always be revalidated, or a stale service worker
# can keep serving yesterday's JS bundle indefinitely (see Gotcha #9)
aws s3 cp dist/index.html "s3://$BUCKET/index.html" --region ap-south-1 \
  --cache-control "no-cache, no-store, must-revalidate" --content-type "text/html"
aws s3 cp dist/manifest.webmanifest "s3://$BUCKET/manifest.webmanifest" --region ap-south-1 \
  --cache-control "no-cache, no-store, must-revalidate" --content-type "application/manifest+json"
aws s3 cp dist/sw.js "s3://$BUCKET/sw.js" --region ap-south-1 \
  --cache-control "no-cache, no-store, must-revalidate" --content-type "text/javascript"

# CloudFront respects the origin's Cache-Control (managed CachingOptimized policy), so this
# is normally redundant for index.html/manifest/sw.js - but invalidate anyway as a cheap
# safety net against any edge-cache edge case:
aws cloudfront create-invalidation --distribution-id E1W7WX24ARJYJY \
  --paths "/index.html" "/manifest.webmanifest" "/sw.js"
```

Always test against **`https://de4rf40r5r3h7.cloudfront.net`**, not the plain S3 URL - the S3 URL
never runs the service worker (see Gotcha #7), so testing there for a push/PWA change will look
broken even when the code is correct.

### Update an environment variable / rotate a secret

```bash
aws lambda update-function-configuration --function-name citypark-audit-backend \
  --environment 'Variables={MONGO_URL=...,DB_NAME=citypark_audit,JWT_SECRET=...,ADMIN_EMAIL=...,ADMIN_PASSWORD=...,CORS_ORIGINS=*,STAFF_EMAIL_DOMAIN=cityparkhotel.in,GEMINI_API_KEY=...}' \
  --region ap-south-1
```
(Must pass the **entire** variable set each time — this call replaces the whole map, it doesn't merge.)

### Re-seed templates/admin after bumping SEED_VERSION

`lambda_handler.py` runs with `Mangum(app, lifespan="off")` (see Gotcha #2), so `server.py`'s
`@app.on_event("startup")` (which does the seeding) never fires on the deployed Lambda. To pick up
a `SEED_VERSION` bump after editing `SEED_TEMPLATES`:

```bash
# 1. Edit lambda_handler.py: lifespan="off" -> lifespan="auto", rebuild+deploy the zip as above
# 2. Trigger exactly one request to force a cold start (lifespan startup runs before the route
#    handler, so this works even if the request itself 401s/404s):
curl -s https://ub8pyznzb7.execute-api.ap-south-1.amazonaws.com/api/templates -H "Authorization: Bearer x"
# 3. Immediately revert lifespan="auto" -> "off" and rebuild+deploy again, before any second
#    request can hit the same warm container and crash (Gotcha #2)
# 4. Verify: log in and GET /api/templates, confirm the new content is there
```

### Update the notifier Lambda and redeploy

```bash
mkdir notifier_pkg && cd notifier_pkg
pip install -q --platform manylinux2014_x86_64 --implementation cp --python-version 3.11 \
  --only-binary=:all: --target . motor==3.3.1 pymongo==4.6.3 dnspython aiohttp cryptography==49.0.0
pip install -q --target . --no-deps http_ece==1.2.1 pywebpush==2.3.0 py-vapid==1.9.4
pip install -q --platform manylinux2014_x86_64 --implementation cp --python-version 3.11 \
  --only-binary=:all: --target . requests typing_extensions

# If http_ece's sdist build fails (`AttributeError: install_layout` - see Gotcha below), it's
# pure Python: `pip download --no-deps http_ece==1.2.1`, `tar xzf` it, then `cp -r` the inner
# `http_ece/` package (minus `tests/`) straight into this dir instead.

cp ../backend/notifier/notifier.py .
zip -qr ../notifier.zip . -x "__pycache__/*" -x "*.pyc"
cd ..

aws s3 cp notifier.zip s3://citypark-audit-src-516887748193-ap-south-1/notifier.zip
aws lambda update-function-code --function-name citypark-audit-notifier \
  --s3-bucket citypark-audit-src-516887748193-ap-south-1 --s3-key notifier.zip \
  --region ap-south-1
```

To test it immediately rather than waiting for the hourly EventBridge trigger:
```bash
aws lambda invoke --function-name citypark-audit-notifier --region ap-south-1 out.json && cat out.json
```

### Tear down everything

```bash
# CloudFront must be disabled before it can be deleted, and disabling takes a few minutes to
# propagate - get-distribution-config for the current ETag first, this is just the shape:
aws cloudfront get-distribution-config --id E1W7WX24ARJYJY  # note the ETag
# ... set "Enabled": false in the config, then:
aws cloudfront update-distribution --id E1W7WX24ARJYJY --if-match <ETag> --distribution-config file://disabled-config.json
# wait for Status to become "Deployed" again (now disabled), then:
aws cloudfront delete-distribution --id E1W7WX24ARJYJY --if-match <new-ETag>

aws events remove-targets --rule citypark-audit-notifier-hourly --ids 1 --region ap-south-1
aws events delete-rule --name citypark-audit-notifier-hourly --region ap-south-1
aws lambda delete-function --function-name citypark-audit-notifier --region ap-south-1
aws iam detach-role-policy --role-name citypark-audit-notifier-role --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
aws iam delete-role --role-name citypark-audit-notifier-role
aws lambda delete-function --function-name citypark-audit-backend --region ap-south-1
aws apigatewayv2 delete-api --api-id ub8pyznzb7 --region ap-south-1
aws s3 rb s3://citypark-audit-frontend-516887748193-ap-south-1 --force
aws s3 rb s3://citypark-audit-src-516887748193-ap-south-1 --force
aws ecr delete-repository --repository-name citypark-audit-backend --force --region ap-south-1
aws codebuild delete-project --name citypark-audit-backend-build --region ap-south-1
aws iam delete-role-policy --role-name citypark-audit-codebuild-role --policy-name citypark-audit-codebuild-policy
aws iam delete-role --role-name citypark-audit-codebuild-role
aws iam detach-role-policy --role-name citypark-audit-apprunner-ecr-access --policy-arn arn:aws:iam::aws:policy/service-role/AWSAppRunnerServicePolicyForECRAccess
aws iam delete-role --role-name citypark-audit-apprunner-ecr-access
aws iam detach-role-policy --role-name citypark-audit-lambda-role --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
aws iam delete-role --role-name citypark-audit-lambda-role
```
Atlas cluster and database user must be deleted separately in the Atlas console.

---

## Alternate Docker / App Runner path

`backend/Dockerfile` still works as a normal Docker deployment target (App Runner, ECS Fargate,
or any container host). The image is already built and pushed to
`516887748193.dkr.ecr.ap-south-1.amazonaws.com/citypark-audit-backend:latest` via the
`citypark-audit-backend-build` CodeBuild project (this was necessary because Docker Hub /
CloudFront image pulls are blocked from the dev sandbox that built this — CodeBuild builds
inside AWS itself and isn't subject to that restriction).

App Runner deployment was attempted first but blocked with `SubscriptionRequiredException` —
this is AWS's automatic new-account restriction on compute services (App Runner, EC2, Lightsail,
ECS/EKS Fargate), separate from billing status. It typically lifts within 24–48 hours, or can be
lifted immediately via an AWS Support "service limit increase" case. Once available, App Runner
can be created directly from the ECR image:

```bash
aws apprunner create-service --cli-input-json file://apprunner-config.json --region ap-south-1
```
using `citypark-audit-apprunner-ecr-access` as the `AccessRoleArn` and the same env vars as the
Lambda function (`Port: "8001"` since the Dockerfile's uvicorn binds there).

---

## Gotchas (things that broke during setup — don't repeat these)

1. **glibc mismatch**: installing Python deps with plain `pip install` on a non-Lambda Linux box
   can produce `manylinux_2_28`+ wheels (e.g. for `bcrypt`) that fail on Lambda's runtime with
   `GLIBC_2.28 not found`. Always install Lambda deps with
   `--platform manylinux2014_x86_64 --implementation cp --python-version 3.11 --only-binary=:all:`.

2. **Motor/Mangum + Lambda warm invocations**: `backend/server.py`'s `@app.on_event("startup")`
   handler (seeds admin user + templates) runs through Mangum's ASGI lifespan protocol. By default
   Mangum re-runs lifespan startup on every invocation, and on a warm container this reuses the
   global `AsyncIOMotorClient` that was bound to a *previous, now-closed* asyncio event loop,
   raising `pymongo.errors.InvalidOperation: Cannot use MongoClient after close`. Fix:
   `Mangum(app, lifespan="off")` in `lambda_handler.py`. This means the startup seed only ever
   ran once (already done, and it's idempotent) — if you need to re-seed after wiping the DB,
   temporarily flip `lifespan="auto"`, invoke once, then flip back to `"off"`.

3. **Lambda invoke permission ARN pattern**: for an HTTP API (v2) with a `$default` catch-all
   route, the `aws lambda add-permission --source-arn` must be `arn:aws:execute-api:...:{api-id}/*`.
   The commonly-copied REST-API pattern `{api-id}/*/*/{proxy+}` does **not** match and API Gateway
   will return a generic `{"message":"Internal Server Error"}` (500) to the client with **no
   corresponding Lambda invocation or CloudWatch log entry at all** — easy to misdiagnose as a
   code bug when it's actually a permissions/ARN-pattern mismatch.

4. **`aws lambda update-function-code` replaces the whole package** — it is not additive. Always
   re-zip the full dependency + source tree, not just the changed file.

5. **This dev sandbox can't pull from Docker Hub or the ECR public gallery** (CloudFront-fronted
   registries return `403 Forbidden` through its egress proxy), and can't open raw TCP to MongoDB
   Atlas (`mongodb+srv://` wire protocol isn't HTTP-proxied). Neither restriction applies to
   resources actually running in AWS (Lambda, CodeBuild) — only to testing directly from this
   sandbox.

6. **`app/+html.tsx` is ignored** because `app.json`'s `web.output` is `"single"` (client-only SPA) —
   expo-router only honors that file for `"static"`/`"server"` output. The PWA `<head>` tags
   (manifest link, icons, service worker registration) are injected into `dist/index.html` after
   the fact by `frontend/scripts/inject-pwa-head.js`, run via `npm run export:web`. If you ever
   switch `web.output` to `"static"`, move that logic back into `+html.tsx` and delete the script.

7. **PWA installability (and push notifications) need HTTPS.** Service workers - which both
   features depend on entirely - refuse to register on a plain-HTTP origin (browsers require
   HTTPS or `localhost`). This was live as an *open* gap for a while: push notifications were
   fully built and looked correct end-to-end (VAPID, subscribe endpoint, notifier Lambda all
   verified working), but nothing could actually arrive because the site was still on the plain
   S3 HTTP URL - `isPushSupported()` would have been silently returning `false` in any real
   browser the whole time. Fixed by putting the CloudFront distribution (`E1W7WX24ARJYJY`) in
   front of the S3 site. **Always use the `https://de4rf40r5r3h7.cloudfront.net` URL** - the
   plain S3 URL still works for viewing the app, but will never support push/install/offline.

8. **Lambda's synchronous invocation payload limit is a hard, non-configurable 6MB** (request and
   response). Audit photos are stored as base64 directly in the audit's JSON body (`photo_base64`
   per item) - a fully-photographed 30-item checklist at full camera resolution can reach 15-20MB+
   and gets the connection reset before any HTTP response comes back, which browsers report as a
   bare `Failed to fetch` with zero diagnostic info (no status code, no CORS error, nothing).
   Mitigated client-side by downscaling photos to max 1024px wide via `expo-image-manipulator`
   before storing (`app/audit/[id].tsx`), plus a client-side payload-size guard before the
   save/complete PUT. If photos ever need to get bigger/more numerous than that allows, the real
   fix is moving photo storage out of the JSON body entirely - upload each photo to S3 directly
   and store a URL/key on the item instead of inline base64.

9. **The service worker can perpetuate a stale app indefinitely if `index.html`/`sw.js` are
   cacheable.** S3 sets no `Cache-Control` by default, so browsers apply heuristic caching - and
   the service worker's own internal `fetch()` calls are *also* subject to that same HTTP cache
   unless told otherwise, which defeats a "network-first" strategy silently (it thinks it fetched
   fresh content; it actually got a cached response). Symptom: a code fix is deployed and verified
   working via `curl`, but a real browser that already has the app open keeps exhibiting the fixed
   bug indefinitely, even across reloads. Fixed by (a) setting
   `Cache-Control: no-cache, no-store, must-revalidate` on `index.html`, `manifest.webmanifest`,
   and `sw.js` specifically (everything else can be long-cached since filenames are content-hashed),
   and (b) `fetch(event.request, { cache: "no-store" })` inside the service worker itself. When
   this bites, a hard refresh / "clear site data" works around it for that one user, but the real
   fix is the headers - don't rely on telling users to hard-refresh.

10. **`pywebpush`'s `send()` calls `requests.post()` with no exception wrapping around the network
    call itself** - only HTTP-level failures (4xx/5xx responses) come back as `WebPushException`.
    A genuinely unreachable/malformed endpoint raises a raw `requests` exception instead. Since
    push sends happen inline inside `register()` and `update_audit()`, catching only
    `WebPushException` would let one stale/bad subscription 500 an unrelated user's registration
    or audit completion. Both `send_push_to_all` implementations (in `server.py` and
    `backend/notifier/notifier.py`) catch a bare `Exception` around each individual send for this
    reason - never narrow that back to `WebPushException` alone.

11. **A stray `frontend/.env` (no suffix) silently overrides `frontend/.env.production` for
    *every* production build, including `expo export`.** This repo's local-testing workflow
    (see the Playwright section above) creates `frontend/.env` with
    `EXPO_PUBLIC_BACKEND_URL=http://localhost:8001` to test against a local mock backend, then is
    supposed to restore `.env.production` afterwards - but `.env.production` was never touched by
    that workflow; the problem is `.env` itself was left behind, and Expo's env loading appears to
    let the base `.env` win over `.env.production` in practice (confirmed by grepping the built
    bundle for `localhost:8001` vs `execute-api`), not the reverse as the precedence docs suggest.
    On top of that, **Metro caches the bundled env value**, so even deleting `.env` doesn't fix a
    build until `.metro-cache`/`node_modules/.cache`/`dist` are also cleared - a plain re-export
    can keep baking in the stale URL. This shipped a production frontend that called
    `http://localhost:8001` for every API request - i.e. the entire app silently broken for real
    users (reported as "Admin login showing failed", but it would have broken everything, not
    just login) - for several days undetected, because `curl`-testing the backend directly always
    looked fine. Fixed by deleting the stray `.env`, clearing Metro's cache, and rebuilding - see
    the sanity-check `grep`s added to the redeploy runbook above. **Always run those greps on
    `dist/` before syncing to S3**, especially after any local-testing session.

12. **`pywebpush`'s `Vapid.from_string()` fallback cannot actually parse a full PEM string** -
    passing `VAPID_PRIVATE_KEY` (the full `-----BEGIN PRIVATE KEY----- ... -----END-----` PEM
    block) straight into `webpush(vapid_private_key=...)` routes through `py_vapid`'s
    `from_string()`, which does `private_key.encode().replace(b"\n", b"")` on the *entire* string -
    stripping newlines but leaving the `-----BEGIN PRIVATE KEY-----`/`-----END-----` text glued
    onto the base64 body, then tries to base64url-decode that mess. It always fails with
    `Could not deserialize key data ... ASN.1 parsing error: invalid length` - every single push
    send, forever, with subscriptions saving successfully and no error surfaced anywhere except a
    per-send warning log. (`Vapid.from_pem()` handles this correctly - it drops the first/last
    line before decoding - but `from_string()`, which is what a bare string argument to `webpush()`
    goes through, does not.) Symptom: users can enable notifications, the toggle works, the
    subscription reaches the backend and saves fine, but *no notification of any kind ever
    arrives*, indefinitely. Verified via CloudWatch logs on `citypark-audit-backend` - real
    subscriptions (`web.push.apple.com`, `fcm.googleapis.com`) were present, every send attempt
    logged the ASN.1 error. Fixed in both `server.py` and `backend/notifier/notifier.py` by
    building a `Vapid01` instance once via `Vapid01.from_pem(VAPID_PRIVATE_KEY.encode())` at
    module load and passing that object (not the raw string) as `vapid_private_key=` - `webpush()`
    special-cases `isinstance(vapid_private_key, Vapid01)` and uses it directly, bypassing
    `from_string()` entirely.

13. **`backend/lambda_handler.py` had regressed to `Mangum(app)` (default `lifespan="auto"`)
    in git, with no record of when or why** - the Gotcha #2 fix (`lifespan="off"`) had apparently
    only ever been applied to whatever zip was manually deployed during the SEED_VERSION toggle
    dance, never committed back to the source file itself. Redeploying straight from git (as any
    normal code-fix redeploy does) silently reintroduced the "Cannot use MongoClient after close"
    crash on warm containers - intermittent 500s on essentially every endpoint, including login/
    register. **`lifespan="off"` must be the permanent, committed state of `lambda_handler.py`** -
    never leave it as `"auto"` after the temporary re-seed toggle in the runbook above, and treat
    any diff that touches this file as high-risk to double check before deploying.

14. **`GET /action-items` had no projection excluding `resolution_photo_base64`** (unlike
    `GET /audits`, which has always excluded `items.photo_base64` - see Gotcha #8). Once enough
    resolved action items accumulated with resolution photos attached, the combined response blew
    past Lambda's 6MB response limit and *every* call to the endpoint failed with a hard 413
    (`Exceeded maximum allowed payload size`) - the Actions tab couldn't load at all, for anyone,
    regardless of filter. Fixed by excluding `resolution_photo_base64` from the list projection
    and adding `GET /action-items/{item_id}` for the single-item fetch the detail sheet now makes
    on demand (only when opening a *resolved* item, since open/in-progress items never have a
    resolution photo). **Any list endpoint that can carry inline base64 photos needs an explicit
    projection excluding them, checked before it ships, not after production data grows into it** -
    this is the same failure mode as Gotcha #8, just on a different endpoint.

15. **The MongoDB Atlas M0 (free tier) cluster hit its 512MB storage cap** - reads kept working
    but every write started failing with a raw, un-JSON'd `500 Internal Server Error` (Lambda's own
    generic error page, meaning the exception was unhandled). Symptom: `POST /audits` and
    `PUT /audits/{id}` both failed - the latter surfaced to users as a bare "Failed to fetch" on
    Complete Audit, with no way to tell it was a storage problem from the client side. Diagnosed by
    noticing GET endpoints worked fine while every write 500'd - that read/write split is the
    signature of a storage-full Atlas cluster, not a code bug. Fixed by upgrading the cluster off
    M0 to a paid tier (M2/M5) via the Atlas UI - confirmed via a live create+complete+delete audit
    round-trip immediately after the upgrade. To prevent recurrence, `backend/notifier/notifier.py`
    now purges `completed` audits older than `HISTORY_RETENTION_DAYS` (60) once per day (guarded by
    a `last_purge_date` doc in `db.meta`, same pattern as the schedule/overdue-item dedup below it)
    - base64 photos inline in audit/action-item documents are what filled the free tier so fast in
    the first place, so retention matters more here than in a typical app.

16. **Meeting Minutes tasks are just `action_items` with a `meeting_minutes_id` tag, not a
    separate task model.** Reusing the existing action-item infrastructure (due dates, assignee,
    priority, status, the overdue-blink UI on Home, the resolved-photo requirement) means a task
    allocated from a meeting is automatically a normal complaint/task everywhere else in the app -
    it shows up in the Actions tab (tagged "From Minutes") and counts toward Home's overdue badge,
    with zero duplicate logic. The one new field this required was `resolved_at` on action items
    (previously only `due_date` + `status` existed, with no record of *when* something was
    actually resolved) - it's stamped once, the first time `status` transitions to `resolved`, and
    never overwritten on a later edit (e.g. reassigning an already-resolved item). "Completed on
    time" for a meeting's tasks is computed as `resolved_at.date() <= due_date`, entirely derived
    at read time in `GET /meeting-minutes` / `GET /meeting-minutes/{id}` (`_summarize_tasks` in
    `server.py`) - nothing is pre-aggregated or denormalized, so there's no separate job to keep in
    sync. `meeting_minutes_id` didn't exist before this feature, so there's no legacy data to worry
    about here - every task that can ever show up in a meeting's summary was created through
    `_build_task_doc`, which always sets `resolved_at: None` up front, so it's guaranteed to get
    stamped correctly whenever it's actually resolved.

17. **`pip install --python-version 3.11 --platform manylinux2014_x86_64 --only-binary=:all:`
    only controls which wheel *tags* pip downloads - it does NOT change how pip evaluates
    conditional dependency markers like `typing_extensions>=4.4; python_version < "3.13"`
    (`aiohttp`/`aiosignal` both declare this).** Marker evaluation always uses the **host**
    Python interpreter actually running pip, not the `--python-version` target. When the dev
    sandbox's own Python is 3.13+, `"3.13" < "3.13"` is false, so pip silently skips installing
    `typing_extensions` into the `--target` dir - even though the Lambda runtime is 3.11, where
    that package genuinely is required. Broke `backend/notifier/notifier.py` after its Dec 2026
    redeploy: `Runtime.ImportModuleError: No module named 'typing_extensions'` on every
    invocation (`aws lambda invoke` with `LogType: Tail` surfaced it immediately - the error
    shows up at cold-start `INIT_REPORT`, not inside the handler). The main backend zip happened
    to escape this because `pydantic`/`pydantic-core` declare an *unconditional* dependency on
    `typing_extensions` (no marker at all), pulling it in regardless of host Python version - pure
    luck, not a safeguard. **Explicitly `pip install --target . typing_extensions` (no markers,
    no version pin needed) into every Lambda package, every time, regardless of what else is
    being installed** - don't rely on transitive resolution for this one. Worth a final check
    before trusting any deploy: `ls <pkg_dir> | grep -i typing_extensions`.

18. **`http_ece`'s sdist build can fail entirely depending on the sandbox's installed
    `setuptools` version.** It only ships as a `.tar.gz` (no wheel, ever), and its `setup.py`
    uses the legacy `distutils`-era `install` command, which reads an `install_layout`
    attribute that newer `setuptools` versions removed from `Command` - failing with
    `AttributeError: install_layout` partway through `pip install --no-deps http_ece==1.2.1`.
    This is non-deterministic across sessions/sandboxes depending on whatever `setuptools`
    happens to be on `PATH` - it built fine in earlier sessions and failed in this one with no
    code change on either side. Since `http_ece` is pure Python with zero dependencies, the
    robust fix is to skip pip's build step entirely: `pip download --no-deps http_ece==1.2.1`,
    `tar xzf` it, and `cp -r http_ece-1.2.1/http_ece` (drop the `tests/` subfolder) straight into
    the Lambda package directory - no setup.py ever runs.

19. **"I redeployed the backend" is not the same as "I redeployed the app."** A session can fix
    and ship backend code (new endpoints, bug fixes) and genuinely verify it end-to-end via
    `curl`/`call_boto3`/Lambda invoke, while the **frontend** on S3/CloudFront - a completely
    separate deploy step - is still months old and has none of it. This exact thing happened
    after deploying the Meeting Minutes backend (Dec 2026): both Lambdas were redeployed and
    verified clean, but the live site's `index.html` was last touched in August - the user opened
    the app and correctly reported "there is nothing" (no Minutes section at all), which read at
    first like a login/access problem but was actually a forgotten deploy step. **Checking
    `HeadObject` on the frontend bucket's `index.html` for its `LastModified` date - compared
    against when the frontend code last changed in git - is a cheap way to catch this *before*
    reporting a backend deploy as "done."** Any session that touches both `backend/` and
    `frontend/` needs both halves of the "Runbooks" section run, not just one.
    Also: `frontend/.env.production` is **not** committed to git (only `.env.production.example`
    is - see Gotcha #11) and does not survive a container reset. Recreate it
    (`EXPO_PUBLIC_BACKEND_URL=https://ub8pyznzb7.execute-api.ap-south-1.amazonaws.com`) before
    every frontend build in a fresh container, or `expo export` silently falls back to
    whatever's in `app.json`/defaults.
