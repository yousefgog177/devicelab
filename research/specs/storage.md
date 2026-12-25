# Storage quota estimate and persistence

Track R1 record group `storage` (review: draft). Machine-readable records: [`storage.json`](storage.json). Profile fields: `memory.diskGB`, `permissions`.

## Summary

StorageManager.estimate() resolves {usage, quota} for the local storage shelf. Quota is an implementation-defined conservative estimate that should be less than total device storage and must not be a function of available storage space; usage need not be exact. A profile's memory.diskGB therefore bounds quota only through the UA's quota policy (needs per-browser research, R2).

Sources:
- spec: https://storage.spec.whatwg.org/#usage-and-quota (section 6)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.storage`](https://storage.spec.whatwg.org/#dom-navigatorstorage-storage) | `StorageManager` | Window, Worker | yes | object; interface: StorageManager [idl-only] | `storage/` |
| [`StorageEstimate.quota`](https://storage.spec.whatwg.org/#dom-storageestimate-quota) | `unsigned long long` | via StorageManager.estimate() |  | integer; range: {"min":0,"max":9007199254740991} [idl-only] | `storage/` |
| [`StorageEstimate.usage`](https://storage.spec.whatwg.org/#dom-storageestimate-usage) | `unsigned long long` | via StorageManager.estimate() |  | integer; range: {"min":0,"max":9007199254740991} [idl-only] | `storage/` |
| [`StorageManager.estimate()`](https://storage.spec.whatwg.org/#dom-storagemanager-estimate) | `Promise<StorageEstimate>` | Window, Worker | yes | promise<StorageEstimate>; promise: true; interface: StorageEstimate; quota: implementation-defined conservative estimate; should be < total storage; must not depend on available space; usage: may be approximate [spec-rule] | `storage/` |
| [`StorageManager.persist()`](https://storage.spec.whatwg.org/#dom-storagemanager-persist) | `Promise<boolean>` | Window | yes | boolean; promise: true [idl-only] | `storage/` |
| [`StorageManager.persisted()`](https://storage.spec.whatwg.org/#dom-storagemanager-persisted) | `Promise<boolean>` | Window, Worker | yes | boolean; promise: true [idl-only] | `storage/` |

## Member-level WPT files (filename or text match)

- `navigator.storage`: `storage/buckets/bucket-quota-indexeddb.tentative.https.any.js`, `storage/buckets/bucket-storage-policy.tentative.https.any.js`, `storage/buckets/buckets_storage_policy.tentative.https.any.js`, `storage/buckets/idlharness-worker.https.any.js`, `storage/estimate-indexeddb.https.any.js`, `storage/estimate-parallel.https.any.js`, +18 more
- `StorageEstimate.quota`: `storage/buckets/bucket-quota-indexeddb.tentative.https.any.js`, `storage/buckets/bucket-storage-policy.tentative.https.any.js`, `storage/buckets/buckets_storage_policy.tentative.https.any.js`, `storage/buckets/storage_bucket_object.tentative.https.any.js`, `storage/estimate-parallel.https.any.js`, `storage/estimate-usage-details.https.tentative.any.js`, +2 more
- `StorageEstimate.usage`: `storage/buckets/storage_bucket_object.tentative.https.any.js`, `storage/estimate-indexeddb.https.any.js`, `storage/estimate-parallel.https.any.js`, `storage/estimate-usage-details-caches.https.tentative.any.js`, `storage/estimate-usage-details-indexeddb.https.tentative.any.js`, `storage/estimate-usage-details-service-workers.https.tentative.window.js`, +6 more
- `StorageManager.estimate()`: `storage/buckets/bucket-quota-indexeddb.tentative.https.any.js`, `storage/buckets/buckets_storage_policy.tentative.https.any.js`, `storage/buckets/storage_bucket_object.tentative.https.any.js`, `storage/estimate-indexeddb.https.any.js`, `storage/estimate-parallel.https.any.js`, `storage/estimate-usage-details-caches.https.tentative.any.js`, +9 more
- `StorageManager.persist()`: `storage/opaque-origin.https.window.js`, `storage/persist-permission-manual.https.html`, `storage/storagemanager-persist-persisted-match.https.window.js`, `storage/storagemanager-persist.https.window.js`, `storage/storagemanager-persist.https.worker.js`, `storage/storagemanager-persisted.https.any.js`
- `StorageManager.persisted()`: `storage/buckets/storage_bucket_object.tentative.https.any.js`, `storage/inherited-origin.https.window.js`, `storage/opaque-origin.https.window.js`, `storage/persist-permission-manual.https.html`, `storage/persisted.https.any.js`, `storage/storagemanager-persist-persisted-match.https.window.js`, +1 more
