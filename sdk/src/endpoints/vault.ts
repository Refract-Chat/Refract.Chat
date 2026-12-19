import { RESTClient } from "../client.js";
import type { IApiResponse } from "../types/api.response.js";
import type { IVaultWrite, IVaultResponse, IVaultPublicKeysResponse } from "../types/vault.js";

export class VaultEndpoint {
  constructor(private client: RESTClient) {}

  /** Only the signed-in user's encrypted vault. Null means not yet provisioned. */
  get(): Promise<IVaultResponse> {
    return this.client.get("/vault");
  }

  /** Call after registration/sign-in, once the user has saved their recovery phrase. */
  create(vault: IVaultWrite): Promise<IVaultResponse> {
    return this.client.post("/vault", vault);
  }

  /** Revision must be the current revision + 1; stale writes return 409. */
  update(vault: IVaultWrite): Promise<IVaultResponse> {
    return this.client.put("/vault", vault);
  }

  /** Permanently delete the vault and all encrypted data. */
  delete(): Promise<IApiResponse> {
    return this.client.delete("/vault");
  }

  getPublicKeys(userGuid: string): Promise<IVaultPublicKeysResponse> {
    return this.client.get(`/vault/keys/${encodeURIComponent(userGuid)}`);
  }
}
