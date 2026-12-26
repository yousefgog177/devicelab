/** Types shared by the user-agent generator and both engines. OS and architecture names are @devicelab/schema's. */
import type { Arch as SchemaArch, OsName as SchemaOsName } from '@devicelab/schema';

export type OsName = SchemaOsName;
export type Arch = SchemaArch;

export interface UaBrand {
  brand: string;
  version: string;
}

/** CDP `Emulation.UserAgentMetadata` shaped client hints. */
export interface UaClientHints {
  brands?: UaBrand[];
  fullVersionList?: UaBrand[];
  platform: string;
  platformVersion: string;
  architecture: string;
  model: string;
  mobile: boolean;
  bitness?: string;
  wow64?: boolean;
  formFactors?: string[];
}
