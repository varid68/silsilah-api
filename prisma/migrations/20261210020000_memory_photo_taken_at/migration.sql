-- When the picture was taken, as the app read it from the file. Empty when the file has no date.
ALTER TABLE silsilah_memory.photo ADD COLUMN taken_at timestamptz;
