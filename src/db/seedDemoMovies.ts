import { loadPaths } from '../config/loadPaths.js';
import { initDatabase, logActivity } from './database.js';

const demoMovies = [
  {
    title: 'The Grid Runner',
    sort_title: 'Grid Runner',
    year: 2021,
    overview:
      'A courier discovers a hidden network beneath the city and must outrun a surveillance system that predicts every move.',
    runtime_minutes: 118,
    rating: 7.4,
    genres: 'Action, Sci-Fi, Thriller',
    poster_path: 'D:\\newflix-media\\library-artwork\\poster-grid-runner.svg',
    file_path: 'D:\\newflix-media\\movies\\The Grid Runner (2021)\\The Grid Runner (2021).mkv',
    container: 'mkv',
    video_codec: 'h264',
    audio_codec: 'aac',
    width: 1920,
    height: 1080,
    duration_seconds: 7080,
    watched: 0,
    resume_position_seconds: 0,
    identified: 1,
  },
  {
    title: 'Harbor Lights',
    sort_title: 'Harbor Lights',
    year: 2019,
    overview:
      'Two strangers stranded in a coastal town overnight begin to suspect the lighthouse is signalling something other than ships.',
    runtime_minutes: 104,
    rating: 7.8,
    genres: 'Drama, Mystery',
    poster_path: 'D:\\newflix-media\\library-artwork\\poster-harbor-lights.svg',
    file_path: 'D:\\newflix-media\\movies\\Harbor Lights (2019)\\Harbor Lights (2019).mp4',
    container: 'mp4',
    video_codec: 'h264',
    audio_codec: 'aac',
    width: 1920,
    height: 1080,
    duration_seconds: 6240,
    watched: 1,
    resume_position_seconds: 0,
    identified: 1,
  },
  {
    title: 'Paper Aeroplanes',
    sort_title: 'Paper Aeroplanes',
    year: 2016,
    overview:
      'A shy inventor and a restless pilot rebuild a grounded airfield using scrap, stubbornness, and a lot of paper planes.',
    runtime_minutes: 96,
    rating: 8.1,
    genres: 'Family, Adventure, Comedy',
    poster_path: 'D:\\newflix-media\\library-artwork\\poster-paper-aeroplanes.svg',
    file_path: 'D:\\newflix-media\\movies\\Paper Aeroplanes (2016)\\Paper Aeroplanes (2016).mkv',
    container: 'mkv',
    video_codec: 'hevc',
    audio_codec: 'ac3',
    width: 3840,
    height: 2160,
    duration_seconds: 5760,
    watched: 0,
    resume_position_seconds: 2450,
    identified: 1,
  },
  {
    title: 'Midnight Circuit',
    sort_title: 'Midnight Circuit',
    year: 2023,
    overview:
      'When a radio DJ receives phone calls from tomorrow night, she tries to stop a crime that has not happened yet.',
    runtime_minutes: 111,
    rating: 6.9,
    genres: 'Crime, Thriller',
    poster_path: 'D:\\newflix-media\\library-artwork\\poster-midnight-circuit.svg',
    file_path: 'D:\\newflix-media\\movies\\Midnight Circuit (2023)\\Midnight Circuit (2023).mkv',
    container: 'mkv',
    video_codec: 'h264',
    audio_codec: 'dts',
    width: 1920,
    height: 1080,
    duration_seconds: 6660,
    watched: 0,
    resume_position_seconds: 0,
    identified: 1,
  },
];

const paths = loadPaths();
const db = initDatabase(paths);

const insert = db.prepare(`
  INSERT INTO movies (
    title, sort_title, year, overview, runtime_minutes, rating, genres, poster_path,
    file_path, container, video_codec, audio_codec, width, height,
    duration_seconds, watched, resume_position_seconds, identified, notes
  ) VALUES (
    @title, @sort_title, @year, @overview, @runtime_minutes, @rating, @genres, @poster_path,
    @file_path, @container, @video_codec, @audio_codec, @width, @height,
    @duration_seconds, @watched, @resume_position_seconds, @identified, @notes
  )
  ON CONFLICT(file_path) DO UPDATE SET
    title = excluded.title,
    sort_title = excluded.sort_title,
    year = excluded.year,
    overview = excluded.overview,
    runtime_minutes = excluded.runtime_minutes,
    rating = excluded.rating,
    genres = excluded.genres,
    poster_path = excluded.poster_path,
    container = excluded.container,
    video_codec = excluded.video_codec,
    audio_codec = excluded.audio_codec,
    width = excluded.width,
    height = excluded.height,
    duration_seconds = excluded.duration_seconds,
    watched = excluded.watched,
    resume_position_seconds = excluded.resume_position_seconds,
    identified = excluded.identified,
    notes = excluded.notes
`);

const tx = db.transaction(() => {
  for (const movie of demoMovies) {
    insert.run({ ...movie, notes: 'Synthetic demo movie for UI preview' });
  }
});
tx();

logActivity('info', 'demo', 'Seeded 4 synthetic demo movies for UI preview');
console.log(`Seeded ${demoMovies.length} demo movies.`);
for (const movie of demoMovies) {
  console.log(` - ${movie.title} (${movie.year})`);
}
