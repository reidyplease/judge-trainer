-- Panel sets: one set judged by all three categories, each through its own lens.
-- `panel` = 1 marks an all-categories set. Its `category` column keeps a valid placeholder
-- (the creator's category, or Singing for an admin) so the existing CHECK still holds;
-- code treats a panel set as belonging to every category.
ALTER TABLE sets ADD COLUMN panel INTEGER NOT NULL DEFAULT 0;

-- Each score remembers the category it was judged in, so benchmarks are worked out per
-- clip PER CATEGORY and a Singing score never mixes with a Music score on the same clip.
ALTER TABLE scores ADD COLUMN category TEXT;
UPDATE scores SET category = (SELECT category FROM people WHERE people.id = scores.person_id);
