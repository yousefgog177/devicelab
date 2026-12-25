/** User-Agent string and User-Agent Client Hints generation (plans/03 §1.2, plans/04 §4.1). */
export {
  type BrandVersionType,
  GREASED_VERSIONS,
  GREASEY_CHARS,
  generateBrandVersionList,
  greasedBrandVersion,
  serializeBrandList,
} from './brands.js';
export { BRAND_LIST_RECORDS, type BrandListRecord, PLATFORM_TOKEN } from './data.js';
export {
  type GeneratedUserAgent,
  generateUserAgent,
  type UaBasis,
  type UaBrowserName,
  type UaGeneratorInput,
  type UaHeader,
  type UaHeaderName,
  type UaMissing,
  type UaValue,
  type UaValueStatus,
  uaChromiumMajor,
} from './generate.js';
export {
  type CdpUserAgentMetadata,
  toUserAgentOverride,
  type UaOverridePlaceholder,
  type UserAgentOverride,
} from './override.js';
