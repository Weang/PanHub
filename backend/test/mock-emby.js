import http from 'node:http';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export function buildMovieItem(id, name, year, tmdb, extra = {}) {
  return {
    Id: id,
    Name: name,
    OriginalTitle: extra.originalTitle || name,
    ProductionYear: year,
    Type: 'Movie',
    Overview: extra.overview || `${name} 的剧情简介`,
    CommunityRating: extra.rating ?? 8.1,
    Genres: extra.genres || ['剧情'],
    ProviderIds: tmdb ? { Tmdb: String(tmdb), Imdb: `tt${tmdb}` } : {},
    DateCreated: extra.dateCreated || '2024-05-01T10:00:00.0000000Z',
    ImageTags: { Primary: 'tag-primary' },
    BackdropImageTags: ['tag-backdrop'],
    Path: `/media/movies/${name} (${year})/${name} (${year}).mkv`,
    RunTimeTicks: 72000000000,
    MediaSources: [
      {
        Path: `/media/movies/${name} (${year})/${name} (${year}).mkv`,
        Container: 'mkv',
        Size: extra.size || 8589934592,
        MediaStreams: [
          { Type: 'Video', Codec: extra.codec || 'hevc', Width: extra.width || 3840, Height: extra.height || 2160 },
          { Type: 'Audio', Codec: 'truehd' },
          { Type: 'Subtitle', Codec: 'srt' },
        ],
      },
    ],
  };
}

export function buildSeriesItem(id, name, year, tmdb, extra = {}) {
  return {
    Id: id,
    Name: name,
    OriginalTitle: extra.originalTitle || name,
    ProductionYear: year,
    Type: 'Series',
    Overview: `${name} 的剧集简介`,
    CommunityRating: extra.rating ?? 8.7,
    Genres: extra.genres || ['科幻'],
    ProviderIds: tmdb ? { Tmdb: String(tmdb), Tvdb: '12345' } : {},
    DateCreated: '2024-01-10T10:00:00.0000000Z',
    ImageTags: { Primary: 'series-primary' },
    BackdropImageTags: ['series-backdrop'],
    RecursiveItemCount: 4,
    ChildCount: 2,
  };
}

export function buildSeasonItem(seriesId, index, name) {
  return {
    Id: `${seriesId}-s${index}`,
    Name: name || `Season ${index}`,
    Type: 'Season',
    SeriesId: seriesId,
    IndexNumber: index,
    ChildCount: 3,
    PremiereDate: `2023-0${index}-01T00:00:00.0000000Z`,
    ImageTags: { Primary: `season-${index}` },
  };
}

export function buildEpisodeItem(seriesId, seasonNumber, index, name, extra = {}) {
  return {
    Id: `${seriesId}-s${seasonNumber}e${index}`,
    Name: name,
    Type: 'Episode',
    SeriesId: seriesId,
    SeasonId: `${seriesId}-s${seasonNumber}`,
    SeriesName: extra.seriesName || '三体',
    ParentIndexNumber: seasonNumber,
    IndexNumber: index,
    Overview: `${name} 的简介`,
    PremiereDate: `2023-0${seasonNumber}-${String(index).padStart(2, '0')}T12:00:00.0000000Z`,
    RunTimeTicks: 27000000000,
    DateCreated: `2023-0${seasonNumber}-${String(index).padStart(2, '0')}T20:00:00.0000000Z`,
    ImageTags: {},
    Path: `/media/tv/${extra.seriesName || '三体'}/Season 0${seasonNumber}/S0${seasonNumber}E0${index}.mkv`,
    MediaSources: [
      {
        Container: 'mkv',
        Size: extra.size || 2147483648,
        MediaStreams: [
          { Type: 'Video', Codec: extra.codec || 'h264', Width: extra.width || 1920, Height: extra.height || 1080 },
          { Type: 'Audio', Codec: 'aac' },
        ],
      },
    ],
  };
}

export const MOCK_DATA = {
  movies: [
    buildMovieItem('mv-1', '流浪地球', 2019, 535167, { size: 12884901888, codec: 'hevc' }),
    buildMovieItem('mv-2', 'Inception', 2010, 27205, { width: 1920, height: 1080, codec: 'h264', size: 4294967296 }),
    buildMovieItem('mv-3', '沙丘', 2021, 438631, { width: 3840, height: 2160 }),
  ],
  series: [buildSeriesItem('sr-1', '三体', 2023, 108545)],
  seasons: [buildSeasonItem('sr-1', 1, '第 1 季'), buildSeasonItem('sr-1', 2, '第 2 季')],
  episodes: [
    buildEpisodeItem('sr-1', 1, 1, '第 1 集'),
    buildEpisodeItem('sr-1', 1, 2, '第 2 集'),
    buildEpisodeItem('sr-1', 1, 3, '第 3 集'),
    buildEpisodeItem('sr-1', 2, 1, '第 4 集'),
  ],
};

/**
 * 最小可用的 Emby/Jellyfin 兼容 Mock 服务器，用于端到端测试。
 * 严格按 Emby 4.x 的响应结构返回数据，且故意把每页条数限制为 limit，
 * 用来验证分页逻辑。
 */
export function createMockEmbyServer(options = {}) {
  const {
    apiKey = 'test-key',
    serverName = 'Mock Emby',
    version = '4.8.0.0',
    pageLimit = 2,
    port = 0,
    host = '127.0.0.1',
    imageMode = 'png',
    data = MOCK_DATA,
    views = [
      { Id: 'lib-movies', Name: '电影', CollectionType: 'movies' },
      { Id: 'lib-tv', Name: '电视剧', CollectionType: 'tvshows' },
      { Id: 'lib-music', Name: '音乐', CollectionType: 'music' },
    ],
  } = options;

  const requests = [];
  const itemNames = new Map([
    ...(data.movies || []).map((item) => [String(item.Id), item]),
    ...(data.series || []).map((item) => [String(item.Id), item]),
    ...(data.seasons || []).map((item) => [String(item.Id), item]),
  ]);

  function posterSvg(name) {
    const palettes = [
      ['#1e3a8a', '#4f7cff'],
      ['#4c1d95', '#a855f7'],
      ['#0f766e', '#22d3ee'],
      ['#7c2d12', '#fb923c'],
      ['#831843', '#f472b6'],
    ];
    let hash = 0;
    for (const char of String(name)) hash = (hash * 31 + char.codePointAt(0)) % 997;
    const [from, to] = palettes[hash % palettes.length];
    const safe = String(name).replace(/[<>&]/g, '');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/>
      </linearGradient></defs>
      <rect width="400" height="600" fill="url(#g)"/>
      <circle cx="330" cy="90" r="130" fill="rgba(255,255,255,0.10)"/>
      <circle cx="60" cy="520" r="150" fill="rgba(0,0,0,0.16)"/>
      <text x="32" y="470" fill="#ffffff" font-size="42" font-family="PingFang SC, sans-serif" font-weight="700">${safe.slice(0, 6)}</text>
      <text x="32" y="512" fill="rgba(255,255,255,0.72)" font-size="20" font-family="PingFang SC, sans-serif">${safe.slice(6, 14)}</text>
    </svg>`;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });

    const token = req.headers['x-emby-token'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === '/System/Info/Public') {
      json(200, { ServerName: serverName, Version: version, Id: 'mock-server-id', OperatingSystem: 'Linux' });
      return;
    }

    // 除 Public 外的接口都要校验 token
    if (!token || token !== apiKey) {
      json(401, { error: 'Unauthorized' });
      return;
    }

    if (url.pathname === '/System/Info') {
      json(200, { ServerName: serverName, Version: version, Id: 'mock-server-id', OperatingSystem: 'Linux' });
      return;
    }

    if (url.pathname === '/Users') {
      json(200, [{ Id: 'user-1', Name: 'admin', Policy: { IsAdministrator: true } }]);
      return;
    }

    if (/^\/Users\/[^/]+\/Views$/.test(url.pathname)) {
      json(200, { Items: views.map((item) => ({ ...item, ImageTags: { Primary: 'view-tag' } })) });
      return;
    }

    if (/^\/Users\/[^/]+\/Items$/.test(url.pathname) || url.pathname === '/Items') {
      const parentId = url.searchParams.get('ParentId');
      const types = String(url.searchParams.get('IncludeItemTypes') || '').split(',').filter(Boolean);
      const startIndex = Number(url.searchParams.get('StartIndex') || 0);
      const requestedLimit = Number(url.searchParams.get('Limit') || pageLimit);
      const limit = Math.min(requestedLimit, pageLimit);

      const view = views.find((item) => String(item.Id) === String(parentId));
      let all = [];
      if (view && view.CollectionType === 'movies' && types.includes('Movie')) all = data.movies;
      else if (view && view.CollectionType === 'tvshows') {
        if (types.includes('Series')) all = data.series;
        else if (types.includes('Season')) all = data.seasons;
        else if (types.includes('Episode')) all = data.episodes;
      }

      json(200, {
        Items: all.slice(startIndex, startIndex + limit),
        TotalRecordCount: all.length,
        StartIndex: startIndex,
      });
      return;
    }

    if (/^\/Items\/[^/]+\/Images\/Primary$/.test(url.pathname)) {
      if (imageMode === 'svg') {
        const id = url.pathname.split('/')[2];
        const item = itemNames.get(decodeURIComponent(id));
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
        res.end(posterSvg(item?.Name || 'PanHub'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG_1PX);
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/Library/Refresh' || /^\/Items\/[^/]+\/Refresh$/.test(url.pathname))) {
      res.writeHead(204);
      res.end();
      return;
    }

    json(404, { error: 'not found', path: url.pathname });
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
