// =============================================================================
//  routes/historical.js — REAL historical OHLCV (CSV) loader API.
//
//  Endpoints (all under /api/historical):
//    POST /upload           multipart CSV upload (field "file"); form/query:
//                           symbol, timeframe. Parses + validates (FAIL CLOSED)
//                           and upserts REAL bars into historical_bars.
//    GET  /summary          per (symbol, timeframe) counts + date ranges.
//    GET  /bars             ?symbol=&timeframe=&limit= — stored REAL bars.
//
//  HONESTY: only REAL user-supplied bars are written here. A malformed file is
//  rejected wholesale with the offending line numbers — nothing partial is saved.
//  Not financial advice.
// =============================================================================
import { Router } from 'express';
import multer from 'multer';
import { parseHistoricalCsv, MAX_CSV_BYTES, PRIMARY_HISTORICAL_SYMBOLS } from '../services/historicalCsv.js';
import {
  upsertHistoricalBars, historicalSummary, loadHistoricalBars, countHistoricalBars,
} from '../store/db.js';
import { audit } from '../store/audit.js';

export const historicalRouter = Router();

// CSV can be a few MB of minute bars — keep in memory with a hard cap.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_CSV_BYTES } });

/** POST /api/historical/upload — multipart CSV (field "file"). */
historicalRouter.post('/upload', upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'No file uploaded (multipart field "file").' });
    }
    const symbol = String(req.body?.symbol || req.query?.symbol || '').trim().toUpperCase();
    const timeframe = String(req.body?.timeframe || req.query?.timeframe || 'daily').trim().toLowerCase();
    const text = req.file.buffer.toString('utf8');

    const parsed = parseHistoricalCsv(text, { symbol, timeframe });
    if (!parsed.ok) {
      // Fail closed — reject the whole file, surface the reasons. Nothing written.
      audit('data', `REJECTED historical CSV for ${symbol || '?'} (${timeframe})`, {
        symbol, timeframe, file: req.file.originalname, errorCount: parsed.errors.length,
      });
      return res.status(422).json({
        ok: false,
        rejected: true,
        symbol, timeframe,
        file: req.file.originalname,
        errors: parsed.errors,
        note: 'File rejected — no bars were stored. Fix the listed rows and re-upload.',
      });
    }

    const written = upsertHistoricalBars(symbol, timeframe, parsed.bars, req.file.originalname);
    audit('data', `Loaded ${written} REAL ${timeframe} bars for ${symbol} from CSV`, {
      symbol, timeframe, file: req.file.originalname, bars: written,
      dataSource: 'historical_csv',
    });

    return res.json({
      ok: true,
      symbol, timeframe,
      file: req.file.originalname,
      barsWritten: written,
      totalStored: countHistoricalBars(symbol, timeframe),
      range: { first: parsed.meta.first, last: parsed.meta.last },
      timeAssumption: parsed.meta.timeAssumption,
      dataSource: 'historical_csv',
      label: 'REAL — user-supplied CSV',
      note: 'These bars are now the REAL data source for this symbol/timeframe '
        + '(getOHLCV / backtests will use them instead of synthetic).',
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

/** GET /api/historical/summary — what REAL history is loaded. */
historicalRouter.get('/summary', (_req, res) => {
  res.json({
    ok: true,
    primaryTargets: PRIMARY_HISTORICAL_SYMBOLS,
    totalBars: countHistoricalBars(),
    loaded: historicalSummary(),
    note: 'Only REAL user-uploaded CSV bars are listed here. Symbols with no entry '
      + 'fall back to clearly-labelled SYNTHETIC bars.',
  });
});

/** GET /api/historical/bars?symbol=&timeframe=&limit= — stored REAL bars. */
historicalRouter.get('/bars', (req, res) => {
  const symbol = String(req.query.symbol || '').trim().toUpperCase();
  const timeframe = String(req.query.timeframe || 'daily').trim().toLowerCase();
  if (!symbol) return res.status(400).json({ ok: false, error: 'Missing ?symbol=' });
  const limit = req.query.limit ? Number(req.query.limit) : undefined;
  const bars = loadHistoricalBars(symbol, timeframe, { limit });
  res.json({
    ok: true,
    symbol, timeframe,
    count: bars.length,
    dataSource: bars.length ? 'historical_csv' : 'none',
    label: bars.length ? 'REAL — user-supplied CSV' : 'No real bars uploaded for this symbol/timeframe.',
    bars,
  });
});
