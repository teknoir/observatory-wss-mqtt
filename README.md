# Observatory WSS-MQTT: the camera list (CACHE_STAT) from MQTT for the Backstage backends

## Getting Started

To run the components locally, follow these steps:

1. Clone the repository
2. Navigate to the project directory
3. Set up `.env` file and forward MQTT service port following [instruction](https://www.notion.so/teknoir/Connect-a-service-in-the-cloud-with-local-development-environment-dff3f37176604d56ac7c7e06f30c9d95)
4. Run the development server:
```bash
   docker compose down && docker compose build --no-cache && docker compose up
```
5. WebSocketServer will be available on  [ws://localhost:8080](ws://localhost:8080)

## Protocol

Two listeners, both on `0.0.0.0`:

- **Public (`WSS_PORT`, default 8080).** On connect the server sends one `CACHE_STAT` message with the cached camera list, then `{ "status": "connected WSS-MQTT" }`. Query parameters, including `?skipstream=true` which the Backstage backends send, are accepted and ignored. A `CLEAR_CAMERA` message is answered with `CAMERA_CLEARED`, `ok: false`, `reason: "forbidden"` and touches nothing. Anything else is ignored.
- **Internal (`INTERNAL_WSS_PORT`, default 8081; `0` turns it off).** `CLEAR_CAMERA` only: no snapshot on connect and nothing streamed. No VirtualService routes this port; the deployment admits only the portal's service accounts (see "Clearing a camera").

`CACHE_STAT` carries the camera list (`stat` cache), one entry per device and peripheral:

```json
{ "type": "CACHE_STAT", "meta": { "size": 1, "devices": { "amr-01": { "peripherals": { "cam1": { "info": { "id": "cam1", "name": "cam1" } } } } } } }
```

The former image relay (`START_IMAGES_STREAM`, `START_RAW_IMAGES_STREAM`, the framerate command and the `video` cache) has been removed; this service only serves the camera list.

## MQTT topics

The service subscribes to three topics (each overridable, shown with its default). All three feed the `stat` cache, the camera list the platform reads:

| Env | Topic | Feeds |
|---|---|---|
| `MQTT_IN_0` | `/devices/+/events/inference` | the rich per-camera `stat` entries (`{ "info": peripheral }`) |
| `MQTT_IN_1` | `/devices/+/state/observatory/cameras` | the camera list (`stat` cache) from the event-processing app's camera metrics |
| `MQTT_IN_2` | `/devices/+/state/nvr-live/cameras` | the camera list (`stat` cache) from the NVR relay sidecar's camera metrics, including relay-only cameras |

A message on `MQTT_IN_0` with a `data.peripheral` (or top-level `peripheral`) that has an `id` writes the `stat` entry `{ "info": peripheral }` with the usual one-day expiry (`statExpiration`). Invalid JSON is ignored.

The two camera metrics topics keep `stat` filled without inference messages, so the camera list does not empty once devices stop publishing them. Both topics carry the same document:

```json
{"apiVersion":"teknoir.org/v1","kind":"Metrics","metadata":{"name":"..."},"spec":{"metrics":[{"metricId":"camera_up","labels":{"camera":"lab-robot"},"value":1}]}}
```

Every distinct `labels.camera` in a `Metrics` document is written as a minimal `stat` entry (`{ "info": { "id": "<camera>", "name": "<camera>" } }`) with the same one-day expiry. An entry that already exists — in particular the richer `{ "info": peripheral }` from `MQTT_IN_0` — is never replaced by this minimal one; only its expiry is refreshed. Anything else on those topics (invalid JSON, a non-`Metrics` `kind`, no `spec.metrics`) is ignored.

## Clearing a camera

A camera that has stopped sending stays in the cached camera list (`stat`) until its entries expire (1 day). To remove one on request — for example a "Remove" button on a stale camera in the portal — send a `CLEAR_CAMERA` message on the **internal** WebSocket listener (`INTERNAL_WSS_PORT`, default 8081; `0` turns it off):

The public listener (`WSS_PORT`) is what browsers reach through the teamspace's Observatory route with only a read claim, so it answers every `CLEAR_CAMERA` with `ok: false`, `reason: "forbidden"` and touches nothing. Never route the internal port through a VirtualService; the deployment admits only the portal's service accounts to it (the portal checks write access, unit scope and a rate limit, and audits each removal). The internal listener handles `CLEAR_CAMERA` only and streams nothing.

```json
{ "type": "CLEAR_CAMERA", "device": "amr-01", "peripheralId": "cam1", "requestId": "abc-123" }
```

`requestId` is optional; when it is a string of at most 64 characters it is echoed back. The reply goes to the requesting socket only:

```json
{ "type": "CAMERA_CLEARED", "meta": { "requestId": "abc-123", "device": "amr-01", "peripheralId": "cam1", "ok": true, "removed": 1 } }
```

On failure `meta.ok` is `false` and `meta.reason` is one of:

- `live` — the camera wrote its `stat` entry within the live window, so it is still reporting and would come straight back.
- `invalid` — `device` or `peripheralId` is missing, not a string, longer than 253 characters, or contains control characters.
- `error` — the cache could not be updated.
- `forbidden` — sent on the public listener.

The live window is `TIME_INTERVAL` milliseconds (default 60 s). Clearing is idempotent: a camera that is not cached is reported `ok` with `removed: 0` (`removed` counts the `stat` entries deleted, so 1 when the camera was cached). A cleared camera re-appears as soon as it sends again.

## Triggers

The following triggers are configured in GCP:
 - push to (main|dev) branch to build and deploy to the corresponding environments
 - push to any branch to build an image and push to GCR

## Build an image & deploy to Teknoir DEV cloud

Run the following command from the root of the repo:

> The only params that can be modified are **SHORT_SHA** and **BRANCH_NAME**. Usually these would be filled in by the build trigger, but this is a manual build and in this context they just tag the image. 

```
gcloud --project=teknoir-mgmt builds submit . \
--config=cloudbuild.yaml \
--timeout=3600 \
--substitutions=\
SHORT_SHA="$(date +%Y%m%d-%H%M%S)",\
BRANCH_NAME="dev"
```

## Build an image & deploy to Teknoir cloud 

Run the following command from the root of the repo:

> The only params that can be modified are **SHORT_SHA** and **BRANCH_NAME**. Usually these would be filled in by the build trigger, but this is a manual build and in this context they just tag the image. 

```
gcloud --project=teknoir-mgmt builds submit . \
--config=cloudbuild.yaml \
--timeout=3600 \
--substitutions=\
SHORT_SHA="1.0.0",\
BRANCH_NAME="main"
```
