/** Compatibility contract for the former model setup routes. No offline downloads. */
export type SpeechModelDefinition = {
  id: string;
  engine: 'openai' | 'google';
  format: 'cloud';
  revision: string;
  repository: string;
  quantization: string;
  relativeDirectory: string;
  files: string[];
  approximateSizeBytes: number;
  recommendedBudgetMiB: number;
};
export function getConfiguredSpeechModel(): SpeechModelDefinition | null {
  const engine = String(process.env.SPEECH_PROVIDER || process.env.TRANSCRIPTION_PROVIDER || 'openai')
    .trim()
    .toLowerCase();
  if (engine !== 'openai' && engine !== 'google') return null;
  const id = String(process.env.SPEECH_MODEL || (engine === 'google' ? 'latest_long' : 'whisper-1')).trim();
  if (!/^[\w.-]{1,180}$/.test(id)) return null;
  return {
    id,
    engine,
    format: 'cloud',
    revision: String(process.env.SPEECH_MODEL_REVISION || 'cloud:' + engine + ':' + id),
    repository: engine === 'openai' ? 'OpenAI' : 'Google Cloud',
    quantization: '',
    relativeDirectory: '',
    files: [],
    approximateSizeBytes: 0,
    recommendedBudgetMiB: 0,
  };
}
export function getSpeechModelCatalog(): SpeechModelDefinition[] {
  const configured = getConfiguredSpeechModel();
  return configured ? [configured] : [];
}
export type SpeechModelDownloadStatus = {
  id: string;
  revision: string;
  engine?: string;
  status: 'unavailable' | 'not_installed' | 'verifying' | 'downloading' | 'ready' | 'failed';
  available: boolean;
  installed: boolean;
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  errorMessage: string | null;
  updatedAt: string | null;
  verifiedAt?: string | null;
};
export class SpeechModelDownloadService {
  public async status(): Promise<SpeechModelDownloadStatus> {
    const config = getConfiguredSpeechModel();
    return {
      id: config?.id || '',
      revision: config?.revision || '',
      engine: config?.engine,
      status: 'unavailable',
      available: false,
      installed: false,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      updatedAt: null,
      errorMessage: 'Modelos offline foram descontinuados. Consulte a saúde do provedor cloud.',
    };
  }
  public async start(_modelId: string, _options?: { force?: boolean }): Promise<SpeechModelDownloadStatus> {
    void _modelId;
    void _options;
    throw new Error('Download local descontinuado; configure um provedor cloud.');
  }
}
