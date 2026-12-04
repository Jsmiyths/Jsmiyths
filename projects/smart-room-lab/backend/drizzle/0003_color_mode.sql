ALTER TABLE light ADD COLUMN color_mode TEXT NOT NULL DEFAULT 'raw'
  CHECK (color_mode IN ('nominal', 'raw'));
