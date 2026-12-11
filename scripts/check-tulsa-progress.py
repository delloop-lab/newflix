import sqlite3

db = sqlite3.connect(r"C:\projects\newflix\data\library.sqlite")
db.row_factory = sqlite3.Row
rows = db.execute(
    """
    SELECT e.id, e.season_number, e.episode_number, e.title,
           e.resume_position_seconds, e.duration_seconds, e.watched, s.title as series
    FROM episodes e
    JOIN series s ON s.id = e.series_id
    WHERE s.title LIKE '%Tulsa%'
    ORDER BY e.season_number, e.episode_number
    """
).fetchall()
print("count", len(rows))
for r in rows:
    pos = r["resume_position_seconds"] or 0
    dur = r["duration_seconds"] or 0
    pct = (pos / dur * 100) if dur else None
    print(
        f"S{r['season_number']:02d}E{r['episode_number']:02d} id={r['id']} "
        f"resume={pos:.1f}s dur={dur} watched={r['watched']} pct={pct} title={r['title']}"
    )
