import {renderOffline, encodeWav} from './core.js';
self.onmessage = ({data}) => {
  try {
    const result = renderOffline(data.project, {sampleRate: 48000, seconds: data.seconds, blockSize: 512});
    const wav = encodeWav(result); self.postMessage({wav, stats: result.stats}, [wav]);
  } catch (error) { self.postMessage({error: error.message}); }
};
