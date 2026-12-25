import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { Qr } from '../lib/ui.tsx';
import './connect.css';

/** One A4 page for the reception desk. Both languages, because nobody chooses a language on paper. */
export default function PosterPage({ code }: { code: string }) {
  const [name, setName] = useState('');
  useEffect(() => { api<{ name: string }>(`/join/${encodeURIComponent(code)}`).then((c) => setName(c.name), () => setName('')); }, [code]);
  const page = `${location.host}/c`;
  return (
    <main className="poster">
      <button className="primary" onClick={() => print()}>Print</button>
      <p className="poster-name">{name}</p>
      <h1>Do not wait here.</h1>
      <p className="poster-hi" lang="hi">यहाँ बैठकर इंतज़ार न करें।</p>
      <Qr value={`${location.origin}/c/${code}`} label="QR code to connect to the clinic" />
      <ol>
        <li>Scan with your phone camera <span lang="hi">फ़ोन के कैमरे से स्कैन करें</span></li>
        <li>Type your token number <span lang="hi">अपना टोकन नंबर डालें</span></li>
        <li>Your phone tells you when to come <span lang="hi">फ़ोन बताएगा कब आना है</span></li>
      </ol>
      <p>No camera? Open <b>{page}</b> and type <b className="code">{code.toUpperCase()}</b></p>
    </main>
  );
}
