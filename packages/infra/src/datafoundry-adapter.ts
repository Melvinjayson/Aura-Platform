import {
  fetchContext,
  type DataFoundryContextEnvelope,
  type FetchContextOptions,
} from '@aura/semantic-core';

export class DataFoundryHttpAdapter {
  constructor(
    private readonly baseUrl: string,
    private readonly serviceToken: string,
  ) {}

  async queryContext(
    params: Omit<FetchContextOptions, 'token' | 'baseUrl'>,
  ): Promise<DataFoundryContextEnvelope> {
    return await fetchContext({
      ...params,
      token: this.serviceToken,
      baseUrl: this.baseUrl,
    });
  }
}
