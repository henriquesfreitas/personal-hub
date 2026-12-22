-- Replace personal default watchlist URL on existing databases without modifying stored config rows.
ALTER TABLE "streaming_config"
ALTER COLUMN "imdbWatchlistUrl" SET DEFAULT 'https://www.imdb.com/user/ur0000000/watchlist/';
