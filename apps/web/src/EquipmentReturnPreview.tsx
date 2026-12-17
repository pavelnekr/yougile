export default function EquipmentReturnPreview({ html }: { html: string }) {
  return (
    <iframe className="equipment-return-preview-frame" title="Предпросмотр акта возврата оборудования" sandbox="" srcDoc={`<!doctype html>
      <html lang="ru"><head>
      <meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
      <style>
        body { margin: 20px auto; padding: 0 20px; max-width: 760px; color: #202a3b; font: 14px/1.5 'Times New Roman', serif; overflow-wrap: anywhere; }
        body > p:nth-of-type(-n+2) { text-align: center; line-height: 1.2; }
        body > p:first-of-type { font-weight: bold; margin-bottom: 0; }
        body > p:nth-of-type(2) { margin-top: 0; }
        body > p:nth-of-type(3) { text-align: justify; }
        table { width: 100%; border-collapse: collapse; margin: 12px 0; }
        td, th { border: 1px solid #bac3cf; padding: 5px; vertical-align: top; }
        td p, th p { margin: 0; }
        body > table:nth-of-type(2) :is(td, th) { font-size: 11pt; text-align: center; vertical-align: middle; }
      </style>
      </head><body>${html}</body></html>`} />
  );
}
