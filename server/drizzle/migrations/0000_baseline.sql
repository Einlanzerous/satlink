-- Empty baseline: establishes the migration history so later migrations apply
-- on top of a recorded start. The tables arrive with the store (SATL-17).
-- Rules for every migration after this one are in docs/design.md.
SELECT 1;
