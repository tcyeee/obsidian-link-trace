declare module "ali-oss" {
  interface OSSListParams {
    prefix?: string;
    delimiter?: string;
    "max-keys"?: number;
    marker?: string;
  }

  interface OSSListResult {
    objects?: { name: string; size: number; etag: string }[];
    prefixes?: string[];
    isTruncated?: boolean;
    nextMarker?: string;
  }

  interface OSSPutOptions {
    mime?: string;
    headers?: Record<string, string>;
  }

  interface OSSHeadResult {
    status: number;
    meta: Record<string, string> | null;
    res: { headers: Record<string, string> };
  }

  interface OSSDeleteMultiOptions {
    quiet?: boolean;
  }

  interface OSSConfig {
    region: string;
    accessKeyId: string;
    accessKeySecret: string;
    bucket: string;
    authorizationV4?: boolean;
    secure?: boolean;
  }

  class OSS {
    constructor(config: OSSConfig);
    list(params: OSSListParams, options?: object): Promise<OSSListResult>;
    put(key: string, data: Buffer, options?: OSSPutOptions): Promise<void>;
    request(params: {
      method: "GET" | "PUT"; bucket: string; subres: string; successStatuses: number[];
      content?: string; mime?: string;
    }): Promise<{ data: Buffer }>;
    get(key: string): Promise<{ content: Buffer }>;
    getBucketACL(name: string): Promise<{ acl: string; owner: { id: string } }>;
    head(key: string): Promise<OSSHeadResult>;
    delete(key: string): Promise<void>;
    deleteMulti(keys: string[], options?: OSSDeleteMultiOptions): Promise<void>;
  }

  export = OSS;
}
