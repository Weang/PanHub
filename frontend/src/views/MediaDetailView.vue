<template>
  <div class="detail-page">
    <div v-if="loading" class="ph-card pad">
      <el-skeleton :rows="10" animated />
    </div>

    <template v-else-if="detail">
      <!-- 沉浸式头部：背景图 + 海报 + 基本信息 -->
      <section class="hero" :class="{ 'no-backdrop': !backdropUrl }">
        <div v-if="backdropUrl" class="hero-bg" :style="{ backgroundImage: `url(${backdropUrl})` }" />
        <div class="hero-mask" />
        <div class="hero-inner">
          <div class="hero-poster">
            <img v-if="posterUrl && !posterFailed" :src="posterUrl" :alt="title" @error="posterFailed = true" />
            <div v-else class="poster-fallback">{{ initials }}</div>
          </div>

          <div class="hero-main">
            <div class="hero-tags">
              <span class="hero-chip solid">{{ isSeries ? '剧集' : '电影' }}</span>
              <span v-if="inLibrary" class="hero-chip ok">已入库</span>
              <span v-else class="hero-chip warn">未入库</span>
              <span v-if="isSeries && local?.missingEpisodeCount" class="hero-chip danger">
                缺 {{ local.missingEpisodeCount }} 集
              </span>
              <span v-if="tmdb?.status" class="hero-chip">{{ statusLabel }}</span>
            </div>

            <h1 class="hero-title">
              {{ title }}
              <span v-if="year" class="hero-year">({{ year }})</span>
            </h1>
            <div v-if="originalTitle && originalTitle !== title" class="hero-original">{{ originalTitle }}</div>

            <div class="hero-meta">
              <span v-if="runtimeText">{{ runtimeText }}</span>
              <span v-for="genre in genres" :key="genre" class="dot-item">{{ genre }}</span>
              <span v-if="rating" class="rating">★ {{ rating.toFixed(1) }}</span>
              <span v-if="voteCount" class="ph-muted" style="font-size: 12px">({{ voteCount }} 人评分)</span>
              <a
                v-for="link in externalLinks"
                :key="link.href"
                class="hero-ext-link"
                :href="link.href"
                target="_blank"
                rel="noopener noreferrer"
              >
                <el-icon><Link /></el-icon>{{ link.label }}
              </a>
            </div>

            <p v-if="tagline" class="hero-tagline">{{ tagline }}</p>

            <div class="hero-actions">
              <!-- 已入库待媒体库刷新：文件已整理到正式目录，媒体库尚未同步，不再提供入库按钮 -->
              <template v-if="ingestPending">
                <el-button size="large" disabled>
                  <el-icon><Clock /></el-icon>
                  <span>已入库待媒体库刷新</span>
                </el-button>
              </template>
              <!-- 未入库：已完结显示「添加入库」，未完结显示「入库并添加追更」 -->
              <template v-else-if="!inLibrary">
                <el-button type="primary" size="large" @click="openIngest(false)">
                  <el-icon><Plus /></el-icon>
                  <span>{{ isOngoing ? '入库并添加追更' : '添加入库' }}</span>
                </el-button>
              </template>
              <!-- 已入库：显示「播放」跳媒体服务器；未完结剧集另显示「添加追更」 -->
              <template v-else>
                <el-button v-if="playUrl" type="primary" size="large" @click="play">
                  <el-icon><VideoPlay /></el-icon>
                  <span>播放</span>
                </el-button>
                <el-button
                  v-if="isSeries && isOngoing"
                  size="large"
                  :type="hasFollowRule ? 'success' : 'default'"
                  plain
                  :loading="subscribing"
                  @click="hasFollowRule ? $router.push('/follow') : subscribe()"
                >
                  <el-icon><Star /></el-icon>
                  <span>{{ hasFollowRule ? '追更中' : '添加追更' }}</span>
                </el-button>
                <el-button
                  v-if="isSeries && local.missingEpisodeCount"
                  size="large"
                  @click="openSupplementDialog"
                >
                  <el-icon><Warning /></el-icon>
                  <span>补缺失集</span>
                </el-button>
              </template>
            </div>
          </div>
        </div>
      </section>

      <div class="body-grid">
        <div class="body-main">
          <!-- 简介 -->
          <section class="block">
            <h2 class="block-title">简介</h2>
            <p v-if="overview" class="overview">{{ overview }}</p>
            <p v-else class="ph-muted">TMDB 与媒体服务器都没有提供简介。</p>
          </section>

          <!-- 制片信息 -->
          <section v-if="crewGroups.length" class="block">
            <div class="crew-grid">
              <div v-for="group in crewGroups" :key="group.job" class="crew-item">
                <div class="crew-job">{{ group.label }}</div>
                <div class="crew-name">{{ group.names.join('、') }}</div>
              </div>
            </div>
          </section>

          <!-- 演员 -->
          <section v-if="cast.length" class="block">
            <div class="block-head">
              <h2 class="block-title">演员阵容</h2>
              <span class="ph-muted" style="font-size: 12px">共 {{ cast.length }} 位</span>
            </div>
            <div class="cast-row">
              <div v-for="person in cast" :key="person.id" class="cast-card">
                <div class="cast-avatar">
                  <div class="cast-avatar-fallback">{{ (person.name || '?').slice(0, 1) }}</div>
                  <img v-if="person.profileUrl" :src="person.profileUrl" :alt="person.name" loading="lazy" @error="$event.target.style.display = 'none'" />
                </div>
                <div class="cast-name" :title="person.name">{{ person.name }}</div>
                <div v-if="person.character" class="cast-role" :title="person.character">{{ person.character }}</div>
              </div>
            </div>
          </section>

          <!-- 季与集（PanHub 核心能力，保留） -->
          <section v-if="isSeries" class="block">
            <div class="block-head">
              <h2 class="block-title">季与集</h2>
              <div class="head-right">
                <span class="ph-muted" style="font-size: 12px">
                  {{ seasons.length }} 季 · {{ totalEpisodes }} 集已入库
                  <template v-if="local?.missingEpisodeCount"> · <b class="danger-text">缺 {{ local.missingEpisodeCount }} 集</b></template>
                </span>
                <el-checkbox v-if="showSpecialToggle" v-model="showSpecials" @change="onToggleSpecials">显示特别篇</el-checkbox>
              </div>
            </div>
            <div v-if="!seasons.length" class="ph-muted">该剧集还没有季/集数据，请先同步媒体服务器。</div>
            <template v-else>
              <div class="season-tabs">
                <button
                  v-for="season in seasons"
                  :key="season.seasonNumber"
                  type="button"
                  class="season-tab"
                  :class="{ 'is-active': season.seasonNumber === selectedSeason }"
                  @click="selectSeason(season.seasonNumber)"
                >
                  <span class="season-cover">
                    <img v-if="seasonCover(season)" :src="seasonCover(season)" :alt="seasonLabel(season.seasonNumber)" loading="lazy" />
                    <span v-else>{{ season.seasonNumber }}</span>
                  </span>
                  <span class="season-tab-text">
                    <span>{{ seasonLabel(season.seasonNumber) }}</span>
                    <span class="season-count">{{ season.availableEpisodeCount }}/{{ season.airedEpisodeCount || season.knownEpisodeCount }}</span>
                    <span v-if="season.missingEpisodeCount" class="season-missing">缺 {{ season.missingEpisodeCount }}</span>
                  </span>
                </button>
              </div>
              <div v-if="episodesLoading" class="ph-muted" style="padding: 16px 0">加载集列表中…</div>
              <div v-else-if="episodes.length" class="episode-grid">
                <div
                  v-for="episode in episodes"
                  :key="episode.id"
                  class="episode-cell"
                  :class="`state-${episode.status}`"
                  @click="openEpisode(episode)"
                >
                  <div class="episode-cover">
                    <img v-if="episodeCover(episode)" :src="episodeCover(episode)" :alt="episode.title || '剧照'" loading="lazy" />
                    <div v-else class="episode-cover-fallback">{{ episodeCode(episode.seasonNumber, episode.episodeNumber) }}</div>
                    <span v-if="episode.status === 'missing'" class="episode-tag missing">缺失</span>
                    <span v-else-if="episode.status === 'transfer_pending'" class="episode-tag pending">待更新</span>
                    <span v-else-if="episode.status === 'unaired'" class="episode-tag">未播出</span>
                  </div>
                  <div class="episode-line">
                    <span class="episode-code">{{ episodeCode(episode.seasonNumber, episode.episodeNumber) }}</span>
                    <span class="episode-name" :class="{ 'is-missing': episode.status === 'missing' }" :title="episode.title">
                      {{ episode.status === 'missing' ? '缺失' : (episode.title || '未命名') }}
                    </span>
                  </div>
                  <div class="episode-air">{{ episode.airDate || '播出时间未知' }}</div>
                </div>
              </div>
              <div v-else class="ph-muted" style="padding: 12px 0">
                该季还没有任何集记录。可能是服务器上确实没有，或尚未同步。
              </div>
            </template>
          </section>

          <!-- 所属合集：电影归属 TMDB 合集时展示，支持勾选入库合集内电影 -->
          <section v-if="movieCollection" class="block collection-block">
            <div class="block-head">
              <h2 class="block-title">所属合集</h2>
            </div>
            <div class="collection-card">
              <div class="collection-cover">
                <img v-if="movieCollection.posterUrl" :src="movieCollection.posterUrl" :alt="movieCollection.name" loading="lazy" />
                <div v-else class="collection-cover-fallback">{{ (movieCollection.name || '集').slice(0, 2) }}</div>
              </div>
              <div class="collection-info">
                <div class="collection-name">{{ movieCollection.name }}</div>
                <div class="collection-meta ph-muted">
                  {{ movieCollection.memberCount || movieCollection.itemCount || 0 }} 部电影
                  <span v-if="movieCollection.ownedCount != null"> · 已入库 {{ movieCollection.ownedCount }} 部</span>
                </div>
                <div v-if="movieCollection.overview" class="collection-overview">{{ movieCollection.overview }}</div>
              </div>
              <el-button type="primary" size="small" class="collection-action" @click="openCollectionIngest">
                <el-icon style="margin-right: 4px"><Plus /></el-icon>一键入库合集
              </el-button>
            </div>
          </section>

          <!-- 推荐：同国家 + 同类型的热门条目 -->
          <section v-if="recommendations.length" class="block">
            <div class="block-head">
              <h2 class="block-title">推荐</h2>
            </div>
            <div class="poster-row">
              <div v-for="item in recommendations" :key="`rec-${item.type}-${item.tmdbId}`" class="mini-poster" @click="openTmdb(item)">
                <div class="mini-poster-frame">
                  <div class="mini-poster-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
                  <img v-if="item.posterUrl" :src="item.posterUrl" :alt="item.title" loading="lazy" @error="$event.target.style.display = 'none'" />
                  <span v-if="item.rating" class="mini-rating">{{ item.rating.toFixed(1) }}</span>
                </div>
                <div class="mini-title" :title="item.title">{{ item.title }}</div>
                <div class="mini-year">{{ item.year || '年份未知' }}</div>
              </div>
            </div>
          </section>

        </div>

        <!-- 右侧信息卡 -->
        <aside class="body-side">
          <div class="info-card">
            <div class="info-row">
              <span class="info-label">ID</span>
              <span class="info-value">{{ tmdb?.tmdbId || detail.item.tmdbId || '—' }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">原始标题</span>
              <span class="info-value">{{ originalTitle || '—' }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">状态</span>
              <span class="info-value">{{ statusLabel || '—' }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">上映日期</span>
              <span class="info-value">{{ tmdb?.releaseDate || '—' }}</span>
            </div>
            <div v-if="tmdb?.digitalReleaseDate" class="info-row">
              <span class="info-label">数字发行</span>
              <span class="info-value">{{ tmdb.digitalReleaseDate }}</span>
            </div>
            <div v-if="tmdb?.physicalReleaseDate" class="info-row">
              <span class="info-label">实体发行</span>
              <span class="info-value">{{ tmdb.physicalReleaseDate }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">原始语言</span>
              <span class="info-value">{{ languageLabel }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">出品国家</span>
              <span class="info-value">{{ countriesText }}</span>
            </div>
            <div v-if="companiesText" class="info-row">
              <span class="info-label">制作公司</span>
              <span class="info-value">{{ companiesText }}</span>
            </div>
            <div v-if="isSeries" class="info-row">
              <span class="info-label">季 / 集</span>
              <span class="info-value">{{ tmdb?.seasons ?? seasons.length }} 季 / {{ tmdb?.episodes ?? totalEpisodes }} 集</span>
            </div>
          </div>

          <div v-if="local" class="info-card">
            <div class="info-row">
              <span class="info-label">媒体文件</span>
              <span class="info-value">{{ detail.fileCount }} 个</span>
            </div>
            <div class="info-row">
              <span class="info-label">所在服务器</span>
              <span class="info-value">{{ detail.fileGroups.length }} 台</span>
            </div>
            <div v-if="isSeries" class="info-row">
              <span class="info-label">完整度</span>
              <span class="info-value">{{ completenessText }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">入库时间</span>
              <span class="info-value">{{ detail.item.lastAddedAt ? formatDateTime(detail.item.lastAddedAt) : '—' }}</span>
            </div>
          </div>

          <div v-if="local && detail.fileCount" class="info-card">
            <el-collapse>
              <el-collapse-item name="files">
                <template #title>
                  <span class="ph-card-title" style="font-size: 13px">文件路径与编码（{{ detail.fileCount }}）</span>
                </template>
                <div v-if="!detail.fileInfoAvailable" class="ph-muted" style="font-size: 12px; line-height: 1.6">
                  媒体服务器未返回路径/编码信息（飞牛影视需通过 8005 Jellyfin 兼容接口读取，重做一次媒体库同步后可见）。
                </div>
                <div v-for="group in detail.fileGroups" :key="group.serverId" class="path-group">
                  <div class="ph-muted" style="font-size: 12px; margin-bottom: 6px">{{ group.serverName }} · {{ group.libraryName }}</div>
                  <div v-for="(file, i) in group.files" :key="file.externalItemId || i" class="path-file">
                    <div class="ph-row wrap" style="gap: 5px">
                      <span v-if="file.resolution" class="ph-chip">{{ file.resolution }}</span>
                      <span v-if="file.videoCodec" class="ph-chip">{{ file.videoCodec }}</span>
                      <span v-if="file.audioCodec" class="ph-chip">{{ file.audioCodec }}</span>
                      <span v-if="file.sizeBytes" class="ph-chip">{{ formatBytes(file.sizeBytes) }}</span>
                    </div>
                    <div class="ph-mono path-line">{{ file.path || '服务器未返回路径' }}</div>
                  </div>
                </div>
              </el-collapse-item>
            </el-collapse>
          </div>
        </aside>
      </div>
    </template>

    <EmptyState v-else title="影视不存在" description="该条目可能已被删除，或媒体库尚未同步。" />

    <el-drawer v-model="episodeDrawer" :title="drawerTitle" size="min(520px, 92vw)">
      <template v-if="activeEpisode">
        <div class="drawer-cover">
          <div class="drawer-cover-fallback">{{ episodeCode(activeEpisode.seasonNumber, activeEpisode.episodeNumber) }}</div>
          <img
            v-if="episodeCover(activeEpisode)"
            :src="episodeCover(activeEpisode)"
            :alt="activeEpisode.title || '剧照'"
            @error="$event.target.style.display = 'none'"
          />
        </div>
        <div class="ph-row wrap" style="gap: 6px; margin-bottom: 12px">
          <span class="ph-chip accent">{{ episodeCode(activeEpisode.seasonNumber, activeEpisode.episodeNumber) }}</span>
          <span v-if="activeEpisode.airDate" class="ph-chip">播出 {{ activeEpisode.airDate.slice(0, 10) }}</span>
          <span v-if="activeEpisode.runtimeMinutes" class="ph-chip">{{ activeEpisode.runtimeMinutes }} 分钟</span>
          <span class="ph-chip" :class="{ danger: activeEpisode.status === 'missing', success: activeEpisode.status === 'available' }">
            {{ STATUS_TEXT[activeEpisode.status] || '状态未知' }}
          </span>
        </div>
        <p v-if="activeEpisode.overview" class="ph-muted" style="font-size: 13px; line-height: 1.7">
          {{ activeEpisode.overview }}
        </p>
        <div class="ph-divider" />
        <strong style="font-size: 13px">入库文件</strong>
        <div v-if="!activeEpisode.availability.length" class="ph-muted" style="font-size: 12.5px; margin-top: 8px">
          没有任何媒体服务器入库这一集。
        </div>
        <div v-for="file in activeEpisode.availability" :key="`${file.serverId}-${file.externalItemId}`" class="file-item">
          <div class="ph-row wrap" style="gap: 8px">
            <span class="ph-chip accent">{{ file.serverName }}</span>
            <span v-if="file.resolution" class="ph-chip">{{ file.resolution }}</span>
            <span v-if="file.videoCodec" class="ph-chip">{{ file.videoCodec }}</span>
            <span v-if="file.audioCodec" class="ph-chip">{{ file.audioCodec }}</span>
            <span v-if="file.sizeBytes" class="ph-chip">{{ formatBytes(file.sizeBytes) }}</span>
          </div>
          <div class="ph-mono" style="margin-top: 6px; font-size: 12.5px; color: var(--ph-text-3); word-break: break-all">
            {{ file.path || '服务器未返回路径' }}
          </div>
        </div>
      </template>
    </el-drawer>

    <!-- 所属合集：勾选要入库的电影 -->
    <el-dialog v-model="collectionIngestDialog" :title="`入库合集 · ${movieCollection?.name || ''}`" width="min(640px, 94vw)" append-to-body>
      <div v-if="collectionItemsLoading" class="ph-muted" style="padding: 16px 0">加载合集电影…</div>
      <template v-else-if="collectionItems.length">
        <div class="supp-tip ph-muted">
          勾选要入库的电影。已入库的影片显示为勾选且不可取消；每部电影会各自创建一个添加任务。
        </div>
        <div class="collection-select-head">
          <el-checkbox
            :model-value="allMissingChecked"
            :indeterminate="someMissingChecked"
            :disabled="!selectableCollectionItems.length"
            @change="toggleAllCollectionItems"
          >
            全选未入库（{{ selectableCollectionItems.length }}）
          </el-checkbox>
          <span class="ph-muted" style="font-size: 12.5px">已选 {{ collectionSelected.size }} 部</span>
        </div>
        <div class="collection-item-list">
          <div v-for="item in collectionItems" :key="item.tmdbMovieId" class="collection-item" :class="{ owned: item.owned }">
            <el-checkbox
              :model-value="item.owned || collectionSelected.has(String(item.tmdbMovieId))"
              :disabled="item.owned || !item.released"
              @change="toggleCollectionItem(String(item.tmdbMovieId), $event)"
            >
              <div class="collection-item-body">
                <div class="collection-item-cover">
                  <img v-if="item.posterUrl" :src="item.posterUrl" :alt="item.title" loading="lazy" />
                  <div v-else class="collection-item-fallback">{{ (item.title || '?').slice(0, 2) }}</div>
                </div>
                <div class="collection-item-text">
                  <div class="collection-item-title">{{ item.title || '未命名' }}</div>
                  <div class="collection-item-sub ph-muted">{{ item.year || '年份未知' }}</div>
                </div>
                <span v-if="item.owned" class="ph-chip success">已入库</span>
                <span v-else-if="!item.released" class="ph-chip">未上映</span>
              </div>
            </el-checkbox>
          </div>
        </div>
      </template>
      <EmptyState v-else title="暂无合集电影" description="合集成员尚未拉取，可先在电影合集页刷新该合集。" />
      <template #footer>
        <el-button @click="collectionIngestDialog = false">取消</el-button>
        <el-button type="primary" :disabled="!collectionSelected.size" :loading="collectionIngesting" @click="confirmCollectionIngest">
          开始入库（{{ collectionSelected.size }}）
        </el-button>
      </template>
    </el-dialog>

    <!-- 添加入库弹窗：TMDB 条目或本地 0 文件条目使用 -->
    <el-dialog v-model="ingestDialog" title="添加入库" width="min(560px, 94vw)">
      <div class="ingest-body">
        <div class="section-label">1. 选择网盘</div>
        <el-radio-group v-model="form.cloudMode" class="cloud-mode">
          <el-radio value="auto">系统自动选择</el-radio>
          <el-radio value="custom">自定义网盘</el-radio>
        </el-radio-group>

        <div v-if="form.cloudMode === 'custom'" class="provider-list">
          <div v-if="!transferableAccounts.length" class="ph-muted" style="font-size: 12px">
            没有可用的转存网盘账号，请先在「网盘管理」添加。
          </div>
          <div
            v-for="account in transferableAccounts"
            :key="account.id"
            class="provider-item"
            :class="{ active: form.cloudAccountId === account.id }"
            @click="form.cloudAccountId = account.id"
          >
            <div class="provider-main">
              <span class="provider-name">{{ account.nickname || account.name }}</span>
              <span class="ph-chip success">{{ providerLabel(account.provider) }}</span>
            </div>
            <div class="provider-hint">{{ account.provider === 'quark' ? '支持转存' : '该网盘文件接口尚未接入' }}</div>
          </div>
        </div>

        <div class="section-label" style="margin-top: 14px">2. 搜寻偏好</div>
        <SearchPreference v-model="searchPref" />
        <div class="section-label" style="margin-top: 14px">3. 下载选项</div>
        <el-checkbox v-model="form.downloadToLocal">
          下载到本地媒体目录
        </el-checkbox>
        <div v-if="form.downloadToLocal" style="margin-top: 8px; padding-left: 22px">
          <div class="ph-muted" style="font-size: 12.5px; margin-bottom: 6px">
            可直接使用系统设置的目录，也可在此临时指定；下载完成后会删除网盘上对应的文件。
          </div>
          <el-input v-model="form.downloadDir" placeholder="输入本地绝对路径，如 /Volumes/Media/电影" />
        </div>
      </div>
      <template #footer>
        <el-button @click="ingestDialog = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="form.cloudMode === 'custom' && !form.cloudAccountId"
          :loading="submitting"
          @click="confirmIngest"
        >开始添加</el-button>
      </template>
    </el-dialog>

    <!-- 补缺失集：勾选要补齐的季/集 -->
    <el-dialog v-model="supplementDialog" title="选择要补齐的季集" width="min(620px, 94vw)" append-to-body>
      <div v-if="supplementLoading" class="ph-muted" style="padding: 16px 0">加载缺失集…</div>
      <template v-else-if="supplementSeasons.length">
        <div class="supp-tip ph-muted">点击季可展开/收起；勾选整季或其中几集，只会补齐勾选的集。</div>
        <div class="section-label" style="margin: 10px 0 6px">搜寻偏好</div>
        <SearchPreference v-model="searchPref" />
        <div style="height: 10px" />
        <div v-for="season in supplementSeasons" :key="season.seasonNumber" class="supp-season">
          <div class="supp-season-head" @click="toggleSeasonExpand(season.seasonNumber)">
            <div class="supp-season-cover">
              <img v-if="seasonCover(season)" :src="seasonCover(season)" :alt="seasonLabel(season.seasonNumber)" loading="lazy" />
              <div v-else class="supp-season-cover-fallback">{{ season.seasonNumber === 0 ? 'SP' : `S${season.seasonNumber}` }}</div>
            </div>
            <div class="supp-season-info">
              <div class="supp-season-title">
                <el-icon class="supp-season-arrow" :class="{ expanded: isSeasonExpanded(season.seasonNumber) }"><ArrowRight /></el-icon>
                <b>{{ season.seasonNumber === 0 ? '特别篇' : `第 ${season.seasonNumber} 季` }}</b>
                <span class="ph-muted">（{{ season.missing.length }} 集缺失）</span>
              </div>
              <div class="supp-season-progress ph-muted">已选 {{ seasonCheckedCount(season) }}/{{ season.missing.length }}</div>
            </div>
            <el-checkbox
              :model-value="isSeasonChecked(season)"
              :indeterminate="isSeasonIndeterminate(season)"
              @click.stop
              @change="toggleSeason(season, $event)"
            >
              全选
            </el-checkbox>
          </div>
          <div v-show="isSeasonExpanded(season.seasonNumber)" class="supp-episodes">
            <el-checkbox
              v-for="ep in season.missing"
              :key="ep.episodeNumber"
              :model-value="isEpisodeChecked(season.seasonNumber, ep.episodeNumber)"
              @change="toggleEpisode(season.seasonNumber, ep.episodeNumber, $event)"
            >
              <span class="supp-ep-code">{{ episodeCode(season.seasonNumber, ep.episodeNumber) }}</span>
              <span class="supp-ep-title">{{ ep.title || '未命名' }}</span>
              <span v-if="ep.transferPending" class="ph-chip warn">待更新</span>
            </el-checkbox>
          </div>
        </div>
      </template>
      <EmptyState v-else title="没有可补的缺失集" description="该剧已播出的集都已入库，或尚未执行缺失检测。" />
      <template #footer>
        <span class="ph-muted" style="font-size: 12.5px; margin-right: auto; padding-right: 16px">已选 {{ selectedEpisodeCount }} 集</span>
        <el-button @click="supplementDialog = false">取消</el-button>
        <el-button type="primary" :disabled="!selectedEpisodeCount" :loading="supplementing" @click="confirmSupplement">
          开始补齐
        </el-button>
      </template>
    </el-dialog>

    <!-- 补集 / 添加入库：侧边展开任务详情 -->
    <el-drawer v-model="taskDrawerVisible" :title="activeTask?.typeLabel || '任务详情'" size="min(620px, 94vw)">
      <template v-if="activeTask">
        <div class="ph-row wrap" style="gap: 8px">
          <TaskStatusTag :status="activeTask.status" />
          <span class="ph-muted" style="font-size: 12.5px">{{ activeTask.currentStep || '—' }}</span>
        </div>
        <div style="margin: 16px 0 6px">
          <el-progress
            :percentage="activeTask.progress || 0"
            :status="activeTask.status === 'failed' ? 'exception' : activeTask.status === 'completed' ? 'success' : undefined"
          />
        </div>
        <div v-if="activeTask.error" class="error-box">{{ activeTask.error }}</div>
        <div v-if="activeTask.result?.message" class="ph-muted" style="font-size: 12.5px; margin-top: 8px">
          {{ activeTask.result.message }}
        </div>
        <TransferDetailTable :details="activeTask.result?.organizeDetails || []" />
        <div class="ph-divider" />
        <TaskLogPanel :logs="taskLogs" />
      </template>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { ArrowRight, Back, Clock, Link, Plus, Star, VideoPlay, Warning } from '@element-plus/icons-vue';
import EmptyState from '../components/EmptyState.vue';
import TaskStatusTag from '../components/TaskStatusTag.vue';
import SearchPreference from '../components/SearchPreference.vue';
import TransferDetailTable from '../components/TransferDetailTable.vue';
import TaskLogPanel from '../components/TaskLogPanel.vue';
import { api } from '../api/index.js';
import { episodeCode, formatBytes, formatDateTime, seasonLabel, linkifyLog } from '../utils/format.js';
import { prefsFromSettings, prefsToValues, getLastAccountId, rememberAccount } from '../utils/preference.js';
import { onServerEvent } from '../stores/app.js';

const route = useRoute();
const router = useRouter();

const loading = ref(true);
const detail = ref(null);
const tmdb = ref(null);
const posterFailed = ref(false);
const selectedSeason = ref(null);
const showSpecials = ref(false);
const episodes = ref([]);
const episodesLoading = ref(false);
const episodeDrawer = ref(false);
const activeEpisode = ref(null);

// 添加入库（TMDB 条目或本地 0 文件条目）
const ingestDialog = ref(false);
const submitting = ref(false);
const cloudAccounts = ref([]);
const providerMap = ref({});
const localSettings = ref({ movieDir: '', tvDir: '' });
const form = reactive({ cloudMode: 'auto', cloudAccountId: null, downloadToLocal: false, downloadDir: '' });
const searchPref = reactive(prefsFromSettings());
const activeTask = ref(null);
const taskLogs = ref([]);
const taskDrawerVisible = ref(false);
const subscribing = ref(false);
const supplementing = ref(false);
// 补缺失集选择弹窗
const supplementDialog = ref(false);
const supplementLoading = ref(false);
const supplementSeasons = ref([]);          // [{seasonNumber, missing:[{episodeNumber,title,airDate,transferPending}]}]
const selectedEpisodes = ref(new Set());    // `${season}:${episode}`
const expandedSeasons = ref(new Set());     // 展开的季号集合，默认全收起
const pendingFollow = ref(false);   // 入库完成后自动建追更规则

// 所属合集：勾选入库合集内电影
const collectionIngestDialog = ref(false);
const collectionItemsLoading = ref(false);
const collectionItems = ref([]);           // 合集成员（含 owned/released）
const collectionSelected = ref(new Set()); // 勾选的未入库 tmdbId
const collectionIngesting = ref(false);
let pollTimer = null;
let followTimer = null;
let unsubscribeEvents = null;

const isTmdbMode = computed(() => route.name === 'media-tmdb' || Boolean(route.params.tmdbId));
const tmdbId = computed(() => route.params.tmdbId || detail.value?.item?.tmdbId || null);

const isSeries = computed(() =>
  isTmdbMode.value
    ? route.params.type === 'series' || detail.value?.item?.type === 'series'
    : detail.value?.item?.type === 'series',
);

const transferableAccounts = computed(() => {
  const list = Array.isArray(cloudAccounts.value) ? cloudAccounts.value : [];
  return list.filter((account) => providerMap.value[account.provider]?.capabilities?.transfer);
});
function providerLabel(provider) {
  return providerMap.value[provider]?.label || provider || '未知网盘';
}
const localDir = computed(() => (isSeries.value ? localSettings.value.tvDir : localSettings.value.movieDir));

// 本地条目：TMDB 模式会构造 id:null 的占位 item，必须按真实本地 ID 判断，否则一律误显示「已入库」
const local = computed(() => {
  const item = detail.value?.item;
  return item && item.id ? item : null;
});
/** 是否真的在库：本地条目存在且服务器上有文件（0 文件视为未入库） */
const inLibrary = computed(() => Boolean(local.value) && Number(detail.value?.fileCount || 0) > 0);
/** 已入库待媒体库刷新：入库任务已整理出文件，但媒体库还没同步到（此时不提供入库按钮） */
const ingestPending = computed(() => Boolean(detail.value?.ingestPending) && !inLibrary.value);

// 未完结（连载中）：TMDB status 或 inProduction/下一集播出日期标志
const isOngoing = computed(() => {
  const status = String(tmdb.value?.status || detail.value?.item?.tmdbStatus || '').toLowerCase();
  if (['returning series', 'in production', 'planned', 'upcoming'].includes(status)) return true;
  if (tmdb.value?.inProduction === true || detail.value?.item?.inProduction === true) return true;
  return Boolean(tmdb.value?.nextEpisodeAirDate || detail.value?.item?.nextEpisodeAirDate);
});
const hasFollowRule = computed(() => Boolean(detail.value?.follow?.hasRule));

// 播放：取第一个有 webUrl 的媒体服务器组
const playUrl = computed(() => {
  const groups = detail.value?.fileGroups || [];
  const group = groups.find((item) => item.webUrl);
  return group?.webUrl || null;
});

const title = computed(() => tmdb.value?.title || detail.value?.item?.title || '');
const originalTitle = computed(() => tmdb.value?.originalTitle || detail.value?.item?.originalTitle || '');
const year = computed(() => detail.value?.item?.year || (tmdb.value?.releaseDate ? Number(String(tmdb.value.releaseDate).slice(0, 4)) : null));
const overview = computed(() => tmdb.value?.overview || detail.value?.overview || '');
const tagline = computed(() => tmdb.value?.tagline || '');
const genres = computed(() => tmdb.value?.genres?.length ? tmdb.value.genres : detail.value?.item?.genres || []);
const rating = computed(() => tmdb.value?.rating ?? detail.value?.item?.rating ?? null);
const voteCount = computed(() => tmdb.value?.voteCount || 0);
const backdropUrl = computed(() => tmdb.value?.backdropUrl || detail.value?.item?.backdropUrl || null);
const posterUrl = computed(() => tmdb.value?.posterUrl || detail.value?.item?.posterUrl || null);
const cast = computed(() => tmdb.value?.cast || []);
const recommendations = computed(() => tmdb.value?.recommendations || []);

// 所属合集：本地详情里带 collection；TMDB 模式复用本地详情时同样有
const movieCollection = computed(() => (isSeries.value ? null : detail.value?.collection || null));
// 可勾选的电影：未入库且已上映
const selectableCollectionItems = computed(() =>
  collectionItems.value.filter((item) => !item.owned && item.released),
);
const allMissingChecked = computed(() =>
  selectableCollectionItems.value.length > 0 && selectableCollectionItems.value.every((item) => collectionSelected.value.has(String(item.tmdbMovieId))),
);
const someMissingChecked = computed(() =>
  selectableCollectionItems.value.some((item) => collectionSelected.value.has(String(item.tmdbMovieId))) && !allMissingChecked.value,
);

const runtimeText = computed(() => {
  const minutes = tmdb.value?.runtimeMinutes || detail.value?.item?.runtimeMinutes;
  if (!minutes) return '';
  if (isSeries.value) return `单集 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours} 小时 ${rest} 分钟` : `${minutes} 分钟`;
});

const STATUS_MAP = {
  Released: '已上映',
  'Returning Series': '连载中',
  Ended: '已完结',
  Canceled: '已取消',
  'In Production': '制作中',
  Planned: '已计划',
  Rumored: '传闻中',
  PostProduction: '后期制作',
};
const statusLabel = computed(() => STATUS_MAP[tmdb.value?.status] || tmdb.value?.status || detail.value?.item?.tmdbStatus || '');

const LANGUAGE_MAP = { en: '英语', zh: '中文', ja: '日语', ko: '韩语', fr: '法语', de: '德语', es: '西班牙语', ru: '俄语', it: '意大利语' };
const languageLabel = computed(() => {
  const code = tmdb.value?.originalLanguage;
  if (!code) return '—';
  return LANGUAGE_MAP[code] || tmdb.value?.spokenLanguages?.[0] || code;
});
const countriesText = computed(() => (tmdb.value?.countries?.length ? tmdb.value.countries.join('、') : '—'));
const companiesText = computed(() => (tmdb.value?.companies?.length ? tmdb.value.companies.join('、') : ''));

const CREW_LABELS = {
  Director: '导演',
  Screenplay: '编剧',
  Story: '故事',
  Producer: '制片人',
  'Executive Producer': '执行制片',
  Editor: '剪辑',
  'Director of Photography': '摄影',
  'Original Music Composer': '音乐',
};
const crewGroups = computed(() => {
  const groups = new Map();
  for (const person of tmdb.value?.crew || []) {
    const label = CREW_LABELS[person.job] || person.job;
    if (!groups.has(label)) groups.set(label, []);
    const names = groups.get(label);
    if (!names.includes(person.name)) names.push(person.name);
  }
  return [...groups.entries()].map(([label, names]) => ({ label, names }));
});

const externalLinks = computed(() => {
  const links = [];
  if (tmdb.value?.tmdbId) {
    links.push({
      label: 'TheMovieDB',
      href: `https://www.themoviedb.org/${isSeries.value ? 'tv' : 'movie'}/${tmdb.value.tmdbId}`,
    });
  }
  // TMDB 不提供豆瓣条目 ID，按标题打开豆瓣搜索（不伪造具体条目链接）
  const name = String(title.value || '').trim();
  if (name) {
    links.push({
      label: '豆瓣',
      href: `https://search.douban.com/movie/subject_search?search_text=${encodeURIComponent(name)}`,
    });
  }
  return links;
});

const allSeasons = computed(() => detail.value?.seasons || []);
// 本地特别篇季（season 0）：真实入库集数 episodeCount / availableEpisodeCount 都为 0 视为「本地没有」
const localSpecialSeason = computed(() => allSeasons.value.find((season) => Number(season.seasonNumber) === 0) || null);
const localHasSpecials = computed(() => {
  const s = localSpecialSeason.value;
  return Boolean(s && ((Number(s.episodeCount) || 0) > 0 || (Number(s.availableEpisodeCount) || 0) > 0));
});
// TMDB 是否列出特别篇（season 0）：本地详情未加载 tmdb 完整信息时，
// 本地 seasons 里存在 season 0（来自 TMDB 同步）本身就是证据。
const tmdbHasSpecials = computed(() =>
  (tmdb.value?.seasonList || []).some((season) => Number(season.seasonNumber) === 0) ||
  Boolean(localSpecialSeason.value),
);
// 开关仅当「TMDB 有特别篇 且 本地没有特别篇」时显示
const showSpecialToggle = computed(() => tmdbHasSpecials.value && !localHasSpecials.value);
// 季 tab：本地有特别篇时始终显示；本地没有时默认隐藏，需打开开关才显示
const seasons = computed(() =>
  showSpecials.value || localHasSpecials.value
    ? allSeasons.value
    : allSeasons.value.filter((season) => Number(season.seasonNumber) !== 0),
);
const doubanCoverUrl = ref('');
const totalEpisodes = computed(() => seasons.value.reduce((sum, season) => sum + (season.availableEpisodeCount || 0), 0));
const completenessText = computed(() => {
  const value = detail.value?.item?.completeness;
  if (value === null || value === undefined) return '—';
  return `${Math.round(Number(value) * 100)}%`;
});
const initials = computed(() => String(title.value || '?').replace(/\s+/g, '').slice(0, 4));

const STATUS_TEXT = {
  available: '已入库',
  missing: '已播出 · 缺失',
  transfer_pending: '已转存 · 待媒体库更新',
  unaired: '尚未播出',
  special: '特别篇',
  unknown: '播出状态未知',
};
const STATUS_DOT = {
  available: 'online', missing: 'offline', transfer_pending: 'warn',
  unaired: 'unknown', special: 'unknown', unknown: 'unknown',
};

function statusLabelOf(episode) {
  if (episode.status === 'available') return `${episode.availability.length} 台服务器已有`;
  return STATUS_TEXT[episode.status] || '状态未知';
}
function statusDot(status) {
  return STATUS_DOT[status] || 'unknown';
}

/** 季封面：TMDB season poster → 媒体服务器封面 → 豆瓣兜底 */
function seasonCover(season) {
  const fromTmdb = (tmdb.value?.seasonList || []).find((item) => item.seasonNumber === season?.seasonNumber)?.posterUrl;
  return fromTmdb || season?.posterUrl || doubanCoverUrl.value || null;
}

/** 集封面：TMDB still → 豆瓣兜底（豆瓣没有单集剧照，用剧集海报） */
function episodeCover(episode) {
  return episode?.stillUrl || doubanCoverUrl.value || null;
}

async function loadDoubanFallback() {
  if (!isSeries.value) return;
  const name = String(title.value || '').trim();
  if (!name) return;
  try {
    const result = await api.discover.doubanCover(name);
    doubanCoverUrl.value = result.coverUrl || '';
  } catch {
    doubanCoverUrl.value = '';
  }
}

const drawerTitle = computed(() => {
  if (!activeEpisode.value) return '剧集详情';
  return `${activeEpisode.value.title || '未命名'} · ${episodeCode(activeEpisode.value.seasonNumber, activeEpisode.value.episodeNumber)}`;
});

async function subscribe() {
  const mediaItemId = detail.value?.item?.id;
  if (!mediaItemId) {
    ElMessage.warning('该条目尚未入库，请先添加入库');
    return;
  }
  if (subscribing.value) return;
  subscribing.value = true;
  try {
    await api.settings.update(prefsToValues(searchPref));
    await api.follow.createRule({ mediaItemId: Number(mediaItemId) });
    ElMessage.success('已加入自动追更列表，偏好可在「自动追更」页或「系统设置」中修改');
  } catch (error) {
    if (String(error.message).includes('已经存在')) {
      ElMessage.info('这部剧已在追更列表中');
      router.push('/follow');
    } else {
      ElMessage.error(error.message);
    }
  } finally {
    subscribing.value = false;
  }
}
function epKey(seasonNumber, episodeNumber) {
  return `${Number(seasonNumber)}:${Number(episodeNumber)}`;
}

async function openSupplementDialog() {
  const mediaItemId = detail.value?.item?.id;
  if (!mediaItemId) return;
  supplementDialog.value = true;
  supplementLoading.value = true;
  selectedEpisodes.value = new Set();
  expandedSeasons.value = new Set();
  try {
    const result = await api.missing.detail(Number(mediaItemId));
    // 只保留有缺失集且已播出的季；缺省视为无缺失
    supplementSeasons.value = (result.seasons || [])
      .map((season) => ({ ...season, missing: season.missing || [] }))
      .filter((season) => season.missing.length);
  } catch (error) {
    ElMessage.error(error.message);
    supplementSeasons.value = [];
  } finally {
    supplementLoading.value = false;
  }
}

const selectedEpisodeCount = computed(() => selectedEpisodes.value.size);

function isEpisodeChecked(seasonNumber, episodeNumber) {
  return selectedEpisodes.value.has(epKey(seasonNumber, episodeNumber));
}

function isSeasonExpanded(seasonNumber) {
  return expandedSeasons.value.has(Number(seasonNumber));
}

function toggleSeasonExpand(seasonNumber) {
  const next = new Set(expandedSeasons.value);
  const key = Number(seasonNumber);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedSeasons.value = next;
}

function seasonCheckedCount(season) {
  return season.missing.filter((episode) => isEpisodeChecked(season.seasonNumber, episode.episodeNumber)).length;
}

function isSeasonChecked(season) {
  return season.missing.length > 0 && season.missing.every((episode) => isEpisodeChecked(season.seasonNumber, episode.episodeNumber));
}

function isSeasonIndeterminate(season) {
  const count = season.missing.filter((episode) => isEpisodeChecked(season.seasonNumber, episode.episodeNumber)).length;
  return count > 0 && count < season.missing.length;
}

function toggleSeason(season, checked) {
  const next = new Set(selectedEpisodes.value);
  for (const episode of season.missing) {
    const key = epKey(season.seasonNumber, episode.episodeNumber);
    if (checked) next.add(key);
    else next.delete(key);
  }
  selectedEpisodes.value = next;
}

function toggleEpisode(seasonNumber, episodeNumber, checked) {
  const next = new Set(selectedEpisodes.value);
  const key = epKey(seasonNumber, episodeNumber);
  if (checked) next.add(key);
  else next.delete(key);
  selectedEpisodes.value = next;
}

async function confirmSupplement() {
  const mediaItemId = detail.value?.item?.id;
  if (!mediaItemId || !selectedEpisodes.value.size || supplementing.value) return;
  // 按季分组传给后端：每季的集号列表
  const bySeason = new Map();
  for (const key of selectedEpisodes.value) {
    const [season, episode] = key.split(':').map(Number);
    if (!bySeason.has(season)) bySeason.set(season, []);
    bySeason.get(season).push(episode);
  }
  const targets = [...bySeason.entries()].map(([seasonNumber, episodeNumbers]) => ({ seasonNumber, episodeNumbers }));
  supplementing.value = true;
  try {
    await api.settings.update(prefsToValues(searchPref));
    const result = await api.follow.supplementOneshot({
      mediaItemId: Number(mediaItemId), targets, preference: { ...searchPref },
    });
    supplementDialog.value = false;
    ElMessage.success(result.deduplicated ? '已有补缺任务在执行' : '补缺任务已开始');
    if (result.task?.id) startPolling(result.task.id);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    supplementing.value = false;
  }
}
function openTmdb(item) {
  router.push(`/media/tmdb/${item.type === 'series' ? 'series' : 'movie'}/${item.tmdbId}`);
}

/* ---------------- 添加入库（合并自原 DiscoverView） ---------------- */

async function loadIngestOptions() {
  try {
    const [providers, accounts, settings] = await Promise.all([
      api.cloud.providers(),
      api.cloud.accounts(),
      api.settings.list(),
    ]);
    providerMap.value = Object.fromEntries((providers || []).map((item) => [item.value, item]));
    cloudAccounts.value = accounts || [];
    const byKey = Object.fromEntries((settings || []).map((item) => [item.key, item]));
    localSettings.value = {
      movieDir: byKey['local.movieDir']?.value || '',
      tvDir: byKey['local.tvDir']?.value || '',
    };
    Object.assign(searchPref, prefsFromSettings(settings));
    // 上次自定义选择的网盘账号，下次自动选中
    const lastId = getLastAccountId();
    const known = (accounts || []).some((a) => a.id === lastId);
    form.cloudMode = known ? 'custom' : 'auto';
    form.cloudAccountId = known ? lastId : null;
    form.downloadToLocal = false;
    // 下载路径默认用系统设置的对应目录；用户可在弹窗里临时改成任意绝对路径
    form.downloadDir = isSeries.value ? localSettings.value.tvDir : localSettings.value.movieDir;
  } catch (error) {
    ElMessage.error(error.message);
  }
}

function play() {
  if (!playUrl.value) {
    ElMessage.info('该条目所在媒体服务器未配置外网播放地址');
    return;
  }
  window.open(playUrl.value, '_blank', 'noopener,noreferrer');
}

async function openIngest(autoFollow = false) {
  pendingFollow.value = autoFollow;
  const id = String(tmdbId.value || '').trim();
  if (!/^\d+$/.test(id)) {
    ElMessage.warning('该条目没有 TMDB ID，无法自动添加入库');
    return;
  }
  activeTask.value = null;
  stopPolling();
  await loadIngestOptions();
  ingestDialog.value = true;
}

async function confirmIngest() {
  if (form.downloadToLocal && !form.downloadDir?.trim()) {
    ElMessage.warning('请填写下载路径，或取消勾选「下载到本地媒体目录」');
    return;
  }
  submitting.value = true;
  try {
    await api.settings.update(prefsToValues(searchPref));
    const customId = form.cloudMode === 'custom' ? form.cloudAccountId : null;
    if (customId) rememberAccount(customId);
    const result = await api.ingest.run({
      tmdbId: String(tmdbId.value),
      type: isSeries.value ? 'series' : 'movie',
      provider: customId ? transferableAccounts.value.find((item) => item.id === customId)?.provider : 'quark',
      cloudAccountId: customId,
      downloadToLocal: form.downloadToLocal,
      localDir: form.downloadToLocal ? form.downloadDir.trim() : null,
    });
    ingestDialog.value = false;
    ElMessage.success(result.deduplicated ? '已有添加任务在排队' : '已开始添加，可在下方查看进度');
    if (result.task?.id) startPolling(result.task.id);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    submitting.value = false;
  }
}

// ===== 所属合集：勾选入库 =====
async function openCollectionIngest() {
  const collection = movieCollection.value;
  if (!collection?.id) {
    ElMessage.warning('该合集尚未同步成员，请先在电影合集页刷新');
    return;
  }
  collectionIngestDialog.value = true;
  collectionItems.value = [];
  collectionSelected.value = new Set();
  collectionItemsLoading.value = true;
  try {
    const result = await api.movieCollections.detail(collection.id);
    collectionItems.value = result?.items || [];
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    collectionItemsLoading.value = false;
  }
}

function toggleCollectionItem(tmdbId, checked) {
  const next = new Set(collectionSelected.value);
  if (checked) next.add(tmdbId);
  else next.delete(tmdbId);
  collectionSelected.value = next;
}

function toggleAllCollectionItems(checked) {
  const next = new Set(collectionSelected.value);
  for (const item of selectableCollectionItems.value) {
    if (checked) next.add(String(item.tmdbMovieId));
    else next.delete(String(item.tmdbMovieId));
  }
  collectionSelected.value = next;
}

async function confirmCollectionIngest() {
  const collection = movieCollection.value;
  if (!collection?.id || !collectionSelected.value.size) return;
  collectionIngesting.value = true;
  try {
    const result = await api.movieCollections.ingestSelected(collection.id, [...collectionSelected.value]);
    collectionIngestDialog.value = false;
    if (result.deduplicated) {
      ElMessage.success(`已提交 ${result.created} 个添加任务（${result.skipped} 个已跳过）`);
    } else {
      ElMessage.success(`已提交 ${result.created} 个添加任务，可在任务中心查看进度`);
    }
    // 若其中有任务被创建，打开第一个任务详情跟踪
    const first = result.tasks?.find((task) => task.taskId);
    if (first) startPolling(first.taskId);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    collectionIngesting.value = false;
  }
}

/** 执行日志时间按本地时区显示 HH:mm:ss（后端存 UTC，直接 slice 会差 8 小时） */
function formatLogTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function startPolling(taskId) {
  stopPolling();
  taskDrawerVisible.value = true;
  const tick = async () => {
    try {
      const detail = await api.tasks.detail(taskId);
      activeTask.value = detail.task || detail;
      taskLogs.value = detail.logs || [];
      if (['completed', 'failed', 'cancelled'].includes(activeTask.value?.status)) {
        stopPolling();
        if (activeTask.value.status === 'completed') {
          ElMessage.success('任务完成，媒体库扫描已通知');
          setTimeout(load, 1500);
          if (pendingFollow.value && isSeries.value) attachFollowWhenReady();
        }
      }
    } catch {
      stopPolling();
    }
  };
  tick();
  pollTimer = setInterval(tick, 2500);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** 入库完成后按 tmdbId 轮询本地条目，出现后自动创建追更规则（最多 20 次 × 3 秒） */
async function attachFollowWhenReady() {
  stopFollowPolling();
  let attempt = 0;
  const id = String(tmdbId.value || '').trim();
  const tick = async () => {
    attempt += 1;
    try {
      const { local: found } = await api.resources.localLookup({ tmdbId: id, type: 'series' });
      if (found?.mediaItemId) {
        stopFollowPolling();
        try {
          await api.follow.createRule({ mediaItemId: found.mediaItemId, enabled: true });
          ElMessage.success('已为该剧自动创建追更规则');
        } catch (error) {
          // 409=已存在规则，视为成功；其它错误提示
          if (error?.response?.status !== 409 && !String(error.message).includes('已经存在')) {
            ElMessage.warning(`追更规则创建失败：${error.message}`);
          }
        }
        return;
      }
    } catch {
      // 网络波动继续重试
    }
    if (attempt >= 20) {
      stopFollowPolling();
      ElMessage.info('媒体库同步尚未完成，追更规则请稍后在「自动追更」页添加');
    }
  };
  tick();
  followTimer = setInterval(tick, 3000);
}

function stopFollowPolling() {
  if (followTimer) {
    clearInterval(followTimer);
    followTimer = null;
  }
}

/** 默认选中的季：跳过特别篇（season 0），避免开关未打开却默认显示特别篇集 */
function firstRegularSeason(seasonList = []) {
  return seasonList.find((season) => Number(season.seasonNumber) !== 0) || null;
}

async function loadEpisodes(seasonNumber) {
  if (seasonNumber === null || seasonNumber === undefined) return;
  episodesLoading.value = true;
  try {
    if (!detail.value?.item?.id) {
      // 本地无条目（纯 TMDB 模式）：拉 TMDB 预期集，每集标记为未入库
      const result = await api.discover.tmdbSeason({ tmdbId: route.params.tmdbId, seasonNumber });
      const today = new Date().toISOString().slice(0, 10);
      episodes.value = (result.episodes || []).map((episode) => ({
        id: `tmdb-${seasonNumber}-${episode.episodeNumber}`,
        seasonNumber,
        episodeNumber: episode.episodeNumber,
        title: episode.title,
        status: episode.airDate && episode.airDate > today ? 'unaired' : 'missing',
        airDate: episode.airDate,
        availability: [],
      }));
    } else {
      const result = await api.media.episodes(detail.value.item.id, seasonNumber);
      episodes.value = result.episodes;
    }
  } catch (error) {
    ElMessage.error(error.message);
    episodes.value = [];
  } finally {
    episodesLoading.value = false;
  }
}

function selectSeason(seasonNumber) {
  selectedSeason.value = seasonNumber;
  loadEpisodes(seasonNumber);
}

function onToggleSpecials(checked) {
  if (checked) {
    selectSeason(0);
  } else {
    const first = seasons.value[0]?.seasonNumber;
    selectedSeason.value = first ?? null;
    if (first !== null && first !== undefined) loadEpisodes(first);
    else episodes.value = [];
  }
}

function openEpisode(episode) {
  activeEpisode.value = episode;
  episodeDrawer.value = true;
}

async function load() {
  loading.value = true;
  posterFailed.value = false;
  tmdb.value = null;
  detail.value = null;
  selectedSeason.value = null;
  episodes.value = [];
  try {
    if (isTmdbMode.value) {
      // TMDB 条目：本地可能没有记录，用 tmdb-title 的本地匹配 + tmdb-detail 的完整信息组装成同一份 detail
      const kind = route.params.type === 'series' ? 'series' : 'movie';
      const info = await api.resources.tmdbTitle({ tmdbId: route.params.tmdbId, type: kind });
      let full = null;
      try {
        full = await api.discover.tmdbDetail({ tmdbId: route.params.tmdbId, type: kind === 'series' ? 'tv' : 'movie' });
      } catch {
        full = null;
      }
      // tmdb-detail 提供 cast/recommendations/seasonList，补足 tmdb-title 缺失的字段
      tmdb.value = full ? { ...full, local: info.local } : info;
      if (info.local?.mediaItemId) {
        // 本地已有条目：复用影视库详情数据（含 fileGroups 播放链接、真实季与集），与本地详情完全一致
        const localDetail = await api.media.detail(info.local.mediaItemId);
        detail.value = localDetail;
        const firstSeason = firstRegularSeason(localDetail.seasons);
        if (localDetail.item.type === 'series' && firstSeason) {
          selectedSeason.value = firstSeason.seasonNumber;
          loadEpisodes(firstSeason.seasonNumber);
        }
      } else {
        // 本地无条目：用 TMDB 季概览构造与本地同构的 seasons（无本地文件）
        const seasonList = full?.seasonList || [];
        const seasons = seasonList.map((season) => ({
          seasonNumber: season.seasonNumber,
          name: season.name,
          airedEpisodeCount: season.episodeCount,
          knownEpisodeCount: season.episodeCount,
          availableEpisodeCount: 0,
          missingEpisodeCount: season.episodeCount,
        }));
        detail.value = {
          item: { id: null, type: kind, tmdbId: String(route.params.tmdbId), title: info.title || full?.title, year: info.year, rating: info.rating, posterUrl: info.posterUrl, backdropUrl: info.backdropUrl },
          fileCount: 0,
          fileGroups: [],
          seasons,
          overview: info.overview || full?.overview,
          ingestPending: info.ingestPending || null,
        };
        const firstSeason = firstRegularSeason(seasons);
        if (firstSeason) {
          selectedSeason.value = firstSeason.seasonNumber;
          loadEpisodes(firstSeason.seasonNumber);
        }
      }
    } else {
      const result = await api.media.detail(route.params.id);
      detail.value = result;
      const firstSeason = firstRegularSeason(result.seasons);
      if (result.item.type === 'series' && firstSeason) {
        selectedSeason.value = firstSeason.seasonNumber;
        loadEpisodes(firstSeason.seasonNumber);
      }
      // TMDB 详情是增强信息，失败不影响本地数据展示
      if (result.item.tmdbId) {
        try {
          tmdb.value = await api.discover.tmdbDetail({
            tmdbId: result.item.tmdbId,
            type: result.item.type === 'series' ? 'tv' : 'movie',
          });
        } catch {
          tmdb.value = null;
        }
      }
    }
    doubanCoverUrl.value = '';
    if (isSeries.value) loadDoubanFallback();
  } catch (error) {
    ElMessage.error(error.message);
    detail.value = null;
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  await load();
  // 媒体库同步完成后刷新详情页：让「已入库待媒体库刷新」在文件真正入库后自动消失。
  // 只监听 library.synced（同步完成的明确信号），且仅当前尚未在库时刷新，避免频繁 load。
  unsubscribeEvents = onServerEvent((type) => {
    if (type === 'library.synced' && !inLibrary.value) load();
  });
});
watch(() => [route.params.id, route.params.tmdbId, route.params.type], load);
onBeforeUnmount(() => {
  stopPolling();
  stopFollowPolling();
  if (unsubscribeEvents) unsubscribeEvents();
});
</script>

<style scoped>
.detail-page {
  margin: -18px -22px 0;
}
.hero {
  position: relative;
  min-height: 400px;
  padding: 26px 22px 22px;
  overflow: hidden;
  border-radius: 0 0 18px 18px;
}
.hero.no-backdrop {
  background: var(--ph-panel-2);
}
.hero-bg {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center 22%;
  transform: scale(1.04);
  filter: blur(1px) saturate(1.05);
}
.hero-mask {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.62) 0%, rgba(255, 255, 255, 0.86) 46%, var(--ph-bg) 100%);
}
:global(html.dark) .hero-mask {
  background: linear-gradient(180deg, rgba(8, 11, 18, 0.5) 0%, rgba(10, 13, 20, 0.86) 46%, var(--ph-bg) 100%);
}
.hero-inner {
  position: relative;
  display: flex;
  gap: 24px;
  align-items: flex-end;
  max-width: 1500px;
}
.hero-poster {
  position: relative;
  width: 196px;
  flex: 0 0 auto;
  aspect-ratio: 2 / 3;
  border-radius: 12px;
  overflow: hidden;
  background: var(--ph-panel-3);
  box-shadow: 0 10px 30px rgba(16, 22, 36, 0.22);
}
.hero-poster img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.poster-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 26px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.hero-main {
  flex: 1;
  min-width: 0;
  padding-bottom: 4px;
}
.hero-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.hero-chip {
  font-size: 12px;
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.78);
  color: var(--ph-text-2);
  border: 1px solid var(--ph-border);
  backdrop-filter: blur(6px);
}
:global(html.dark) .hero-chip {
  background: rgba(28, 33, 45, 0.8);
}
.hero-chip.solid {
  background: var(--ph-accent);
  color: #fff;
  border-color: transparent;
}
.hero-chip.ok {
  background: var(--ph-success-soft);
  color: var(--ph-success);
  border-color: transparent;
}
.hero-chip.warn {
  background: var(--ph-warn-soft);
  color: var(--ph-warn);
  border-color: transparent;
}
.hero-chip.danger {
  background: var(--ph-danger-soft);
  color: var(--ph-danger);
  border-color: transparent;
}
.hero-title {
  font-size: 34px;
  font-weight: 800;
  line-height: 1.2;
  margin: 0 0 4px;
  letter-spacing: -0.5px;
}
.hero-year {
  font-weight: 400;
  color: var(--ph-text-3);
  font-size: 24px;
}
.hero-original {
  font-size: 13.5px;
  color: var(--ph-text-3);
  margin-bottom: 8px;
}
.hero-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--ph-text-2);
  margin-bottom: 10px;
}
.hero-meta .dot-item + .dot-item::before,
.hero-meta > span + .dot-item::before {
  content: '·';
  margin-right: 10px;
  color: var(--ph-text-3);
}
.hero-meta .rating {
  color: var(--ph-warn);
  font-weight: 600;
}
.hero-ext-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border: 1px solid var(--ph-border);
  border-radius: 6px;
  color: var(--ph-accent);
  text-decoration: none;
  font-size: 12.5px;
  transition: background 0.15s ease;
}
.hero-ext-link:hover {
  background: var(--ph-accent-soft);
}
.hero-tagline {
  font-size: 15px;
  font-weight: 500;
  color: var(--ph-text);
  margin: 0 0 16px;
  opacity: 0.86;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.body-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 22px;
  padding: 22px;
}
.body-main {
  min-width: 0;
}
.block {
  margin-bottom: 26px;
}
.block-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.block-title {
  font-size: 15px;
  font-weight: 700;
  margin: 0 0 10px;
  padding-left: 10px;
  border-left: 3px solid var(--ph-accent);
  line-height: 1.2;
}
.block-head .block-title {
  margin-bottom: 0;
}

/* 所属合集卡片 */
.collection-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px;
  border: 1px solid var(--ph-border, var(--color-border-tertiary));
  border-radius: 10px;
  background: var(--ph-panel-2, var(--color-background-secondary));
}
.collection-cover {
  width: 56px;
  height: 78px;
  flex: none;
  border-radius: 6px;
  overflow: hidden;
  background: var(--ph-panel-3, var(--color-background-tertiary));
}
.collection-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.collection-cover-fallback {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  font-size: 14px; color: var(--ph-text-3);
}
.collection-info { flex: 1; min-width: 0; }
.collection-name { font-size: 14px; font-weight: 600; line-height: 1.4; }
.collection-meta { font-size: 12px; margin-top: 3px; }
.collection-overview {
  font-size: 12px; color: var(--ph-text-3); margin-top: 6px;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.collection-action { flex: none; }

/* 合集勾选弹窗 */
.collection-select-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 0 10px; margin-bottom: 6px;
  border-bottom: 1px solid var(--ph-border, var(--color-border-tertiary));
}
.collection-item-list { max-height: 46vh; overflow-y: auto; padding-right: 4px; }
.collection-item { padding: 4px 0; }
.collection-item :deep(.el-checkbox) { height: auto; align-items: flex-start; white-space: normal; }
.collection-item :deep(.el-checkbox__input) { margin-top: 12px; }
.collection-item-body {
  display: flex; align-items: center; gap: 10px; min-width: 0;
}
.collection-item-cover {
  width: 34px; height: 46px; flex: none; border-radius: 4px; overflow: hidden;
  background: var(--ph-panel-3, var(--color-background-tertiary));
}
.collection-item-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.collection-item-fallback {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  font-size: 11px; color: var(--ph-text-3);
}
.collection-item-text { flex: 1; min-width: 0; }
.collection-item-title { font-size: 12.5px; line-height: 1.4; }
.collection-item-sub { font-size: 11.5px; margin-top: 2px; }

.head-right {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-left: auto;
}
.overview {
  font-size: 13.5px;
  line-height: 1.9;
  color: var(--ph-text-2);
  margin: 0;
  max-width: 900px;
}
.crew-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 14px 20px;
}
.crew-job {
  font-size: 12.5px;
  color: var(--ph-text-3);
  margin-bottom: 2px;
}
.crew-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ph-text);
}
.links {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.ext-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--ph-border);
  background: var(--ph-panel);
  color: var(--ph-text-2);
  font-size: 12.5px;
  text-decoration: none;
  transition: all 0.15s ease;
}
.ext-link:hover {
  border-color: var(--ph-accent);
  color: var(--ph-accent);
}
.cast-row,
.poster-row {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  padding-bottom: 6px;
  scrollbar-width: thin;
}
.cast-card {
  flex: 0 0 auto;
  width: 92px;
  text-align: center;
}
.cast-avatar {
  position: relative;
  width: 82px;
  height: 82px;
  margin: 0 auto 8px;
  border-radius: 50%;
  overflow: hidden;
  background: var(--ph-panel-3);
}
.cast-avatar img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.cast-avatar-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.cast-name {
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cast-role {
  font-size: 12px;
  color: var(--ph-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-poster {
  flex: 0 0 auto;
  width: 144px;
  cursor: pointer;
}
.mini-poster-frame {
  position: relative;
  aspect-ratio: 2 / 3;
  border-radius: 9px;
  overflow: hidden;
  background: var(--ph-panel-3);
  transition: transform 0.15s ease;
}
.mini-poster:hover .mini-poster-frame {
  transform: translateY(-2px);
}
.mini-poster-frame img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.mini-poster-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 19px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.mini-rating {
  position: absolute;
  top: 6px;
  left: 6px;
  font-size: 13px;
  font-weight: 700;
  color: #fff;
  background: rgba(0, 0, 0, 0.62);
  border-radius: 5px;
  padding: 1px 6px;
}
.mini-title {
  font-size: 12px;
  font-weight: 600;
  margin-top: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-year {
  font-size: 12px;
  color: var(--ph-text-3);
}
.body-side {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.info-card {
  border: 1px solid var(--ph-border);
  border-radius: 12px;
  background: var(--ph-panel);
  overflow: hidden;
}
.info-row {
  display: flex;
  gap: 12px;
  justify-content: space-between;
  padding: 9px 14px;
  border-bottom: 1px solid var(--ph-border);
  font-size: 12.5px;
}
.info-row:last-child {
  border-bottom: none;
}
.info-label {
  color: var(--ph-text-3);
  flex: 0 0 auto;
}
.info-value {
  color: var(--ph-text);
  font-weight: 550;
  text-align: right;
  word-break: break-word;
}
.season-tabs {
  display: flex;
  gap: 10px;
  flex-wrap: nowrap;
  overflow-x: auto;
  padding-bottom: 6px;
  margin-bottom: 12px;
}
.special-toggle-row {
  display: flex; align-items: center; gap: 10px; margin: -4px 0 12px;
  font-size: 12.5px;
}
.season-tab {
  flex: none;
  width: 158px;
  border: 1px solid var(--ph-border);
  background: var(--ph-panel);
  border-radius: 9px;
  padding: 6px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--ph-text-2);
  transition: all 0.15s ease;
}
.season-cover {
  flex: none;
  width: 44px;
  height: 62px;
  border-radius: 5px;
  overflow: hidden;
  background: var(--ph-panel-2);
  display: grid;
  place-items: center;
  color: var(--ph-text-3);
  font-weight: 700;
}
.season-cover img { width: 100%; height: 100%; object-fit: cover; }
.season-tab-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; text-align: left; }
.season-tab:hover {
  border-color: var(--ph-accent);
  color: var(--ph-accent);
}
.season-tab.is-active {
  background: var(--ph-accent-soft);
  border-color: var(--ph-accent);
  color: var(--ph-accent);
  font-weight: 600;
}
.season-count {
  font-size: 12px;
  font-family: var(--ph-mono);
  opacity: 0.8;
}
.season-missing {
  font-size: 12.5px;
  color: var(--ph-danger);
  background: var(--ph-danger-soft);
  border-radius: 4px;
  padding: 1px 5px;
}
.episode-grid {
  display: flex;
  gap: 10px;
  flex-wrap: nowrap;
  overflow-x: auto;
  padding-bottom: 8px;
}
.episode-cell {
  flex: none;
  width: 190px;
  cursor: pointer;
  transition: transform 0.15s ease;
}
.episode-cell:hover {
  transform: translateY(-2px);
}
.episode-cover {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 9px;
  overflow: hidden;
  background: var(--ph-panel-2);
  border: 1px solid var(--ph-border);
}
.episode-cell:hover .episode-cover {
  border-color: var(--ph-accent);
}
.episode-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.episode-cover-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--ph-mono);
  font-size: 22px;
  font-weight: 700;
  color: var(--ph-text-3);
}
/* 集详情抽屉顶部封面横幅 */
.drawer-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 10px;
  overflow: hidden;
  background: var(--ph-panel-2);
  border: 1px solid var(--ph-border);
  margin-bottom: 14px;
}
.drawer-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.drawer-cover-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--ph-mono);
  font-size: 28px;
  font-weight: 700;
  color: var(--ph-text-3);
}
.episode-tag {
  position: absolute;
  right: 6px;
  bottom: 6px;
  font-size: 12.5px;
  padding: 1px 5px;
  border-radius: 4px;
  color: #fff;
  background: rgba(0, 0, 0, 0.68);
}
.episode-tag.missing { background: var(--ph-danger); }
.episode-tag.pending { background: var(--ph-warn, #b8860b); }
/* 补缺失集选择弹窗 */
.supp-tip { font-size: 12.5px; margin-bottom: 12px; }
.supp-season { border: 1px solid var(--ph-border); border-radius: 9px; margin-bottom: 10px; overflow: hidden; }
.supp-season-head {
  display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  background: var(--ph-panel-2); cursor: pointer; user-select: none;
}
.supp-season-head:hover { background: var(--ph-panel-3, var(--ph-panel-2)); }
.supp-season-cover {
  flex: none; width: 60px; height: 34px; border-radius: 5px; overflow: hidden;
  background: var(--ph-panel-3, var(--ph-panel-2));
}
.supp-season-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.supp-season-cover-fallback {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  font-family: var(--ph-mono); font-size: 11px; font-weight: 700; color: var(--ph-text-3);
}
.supp-season-info { flex: 1; min-width: 0; }
.supp-season-title { display: flex; align-items: center; gap: 6px; }
.supp-season-title b { font-size: 13px; }
.supp-season-arrow { font-size: 12px; color: var(--ph-text-3); transition: transform 0.2s; }
.supp-season-arrow.expanded { transform: rotate(90deg); }
.supp-season-progress { font-size: 11.5px; margin-top: 2px; padding-left: 18px; }
.supp-episodes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 10px; padding: 10px 12px; border-top: 1px solid var(--ph-border); }
.supp-episodes :deep(.el-checkbox) { margin-right: 0; height: 26px; }
.supp-ep-code { font-family: var(--ph-mono); color: var(--ph-accent); margin-right: 6px; }
.supp-ep-title { color: var(--ph-text-2); }
@media (max-width: 560px) { .supp-episodes { grid-template-columns: 1fr; } }
.episode-line {
  display: flex;
  align-items: baseline;
  gap: 7px;
  margin-top: 7px;
}
.episode-code {
  font-family: var(--ph-mono);
  font-size: 13px;
  font-weight: 600;
  color: var(--ph-accent);
  flex: none;
}
.episode-name {
  font-size: 12.5px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.episode-name.is-missing {
  color: var(--ph-danger);
}
.episode-air {
  font-size: 11.5px;
  color: var(--ph-text-3);
  margin-top: 2px;
}
.episode-cell.state-unaired {
  opacity: 0.62;
}
.episode-cell.state-special .episode-cover {
  border-color: var(--ph-warn);
}
.danger-text {
  color: var(--ph-danger);
}
.file-item {
  border: 1px solid var(--ph-border);
  border-radius: 10px;
  padding: 10px 12px;
  margin-top: 8px;
  background: var(--ph-panel-2);
}
.path-group + .path-group { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--ph-border); }
.path-file { padding: 8px 0; border-bottom: 1px dashed var(--ph-border); }
.path-file:last-child { border-bottom: none; }
.path-line { font-size: 11.5px; color: var(--ph-text-3); word-break: break-all; margin-top: 5px; line-height: 1.5; }
@media (max-width: 1100px) {
  .body-grid {
    grid-template-columns: 1fr;
  }
  .body-side {
    order: -1;
  }
}
@media (max-width: 720px) {
  .detail-page {
    margin: -12px -12px 0;
  }
  .hero {
    padding: 18px 14px 16px;
    min-height: 320px;
  }
  .hero-inner {
    flex-direction: column;
    align-items: flex-start;
    gap: 14px;
  }
  .hero-poster {
    width: 128px;
  }
  .hero-title {
    font-size: 24px;
  }
  .body-grid {
    padding: 14px;
  }
}

/* 添加入库弹窗 */
.ingest-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.section-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ph-text-2);
  margin-bottom: 6px;
}
.cloud-mode { display: flex; gap: 18px; margin-bottom: 4px; }
.provider-list {
  display: grid;
  gap: 8px;
}
.provider-item {
  border: 1px solid var(--ph-border);
  border-radius: 9px;
  padding: 9px 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.provider-item:hover {
  border-color: var(--ph-accent);
}
.provider-item.active {
  border-color: var(--ph-accent);
  background: var(--ph-accent-soft);
}
.provider-item.disabled {
  opacity: 0.6;
  cursor: not-allowed;
  border-style: dashed;
}
.provider-main {
  display: flex;
  align-items: center;
  gap: 8px;
}
.provider-name {
  font-size: 13px;
  font-weight: 600;
}
.provider-hint {
  font-size: 12.5px;
  color: var(--ph-text-3);
  margin-top: 3px;
  line-height: 1.6;
}
.picked-card {
  border: 1px solid var(--ph-border);
  border-radius: 9px;
  padding: 10px 12px;
  background: var(--ph-panel-2);
}
.picked-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.6;
  word-break: break-all;
}
.pick-failed {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ph-warn);
  background: var(--ph-panel-2);
  border: 1px dashed var(--ph-warn);
  border-radius: 9px;
  padding: 10px 12px;
}
.pick-failed p {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--ph-text-3);
}
.flow-note {
  margin-top: 6px;
}
.flow-note ol {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.9;
  color: var(--ph-text-2);
}
.flow-note code {
  font-family: var(--ph-mono);
  background: var(--ph-panel-2);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 12px;
}
/* 任务详情抽屉 */
.error-box {
  margin-top: 12px; padding: 10px 12px; border-radius: 9px;
  background: var(--ph-danger-soft); color: var(--ph-danger); font-size: 12.5px;
}
.log-box {
  background: var(--ph-panel-2); border: 1px solid var(--ph-border);
  border-radius: 9px; padding: 10px 12px; max-height: 280px; overflow: auto;
}
.log-line { display: flex; gap: 8px; color: var(--ph-text-2); font-size: 12.5px; line-height: 1.7; }
.log-line.error { color: var(--ph-danger); }
.log-line.warn { color: var(--ph-warn); }
.log-time { color: var(--ph-text-3); flex: none; font-family: var(--ph-mono); }
.log-msg { word-break: break-word; }
.log-link { color: var(--ph-accent); text-decoration: underline; }
</style>
