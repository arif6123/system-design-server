import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreatePostDto } from './dto/create-post.dto.js';

@Injectable()
export class PostsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreatePostDto) {
    return this.prisma.post.create({
      data: {
        title: dto.title,
        slug: dto.slug,
        category: dto.category,
        views: dto.views ?? 0,
      },
    });
  }

  async seedMany(count = 100_000) {
    const start = performance.now();
    const categories = ['databases', 'caching', 'networking', 'system-design', 'backend'];
    const batchSize = 5_000;
    let inserted = 0;

    for (let i = 0; i < count; i += batchSize) {
      const currentBatchSize = Math.min(batchSize, count - i);
      const batch = Array.from({ length: currentBatchSize }, (_, idx) => {
        const num = i + idx + 1;
        return {
          title: `System Design Post #${num}`,
          slug: `post-${num}`,
          category: categories[num % categories.length],
          views: Math.floor(Math.random() * 50_000),
        };
      });

      await this.prisma.post.createMany({ data: batch });
      inserted += batch.length;
    }

    const totalPosts = await this.prisma.post.count();
    const durationMs = Number((performance.now() - start).toFixed(2));

    return {
      inserted,
      totalPosts,
      durationMs,
    };
  }

  async findBySlug(slug: string) {
    const start = performance.now();

    const post = await this.prisma.post.findFirst({
      where: { slug },
    });

    const durationMs = Number((performance.now() - start).toFixed(2));

    // Ask PostgreSQL HOW it executed this query
    const plan = await this.prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
      'EXPLAIN ANALYZE SELECT * FROM posts WHERE slug = $1',
      slug,
    );

    return {
      durationMs,
      queryPlan: plan.map((row) => row['QUERY PLAN']),
      post,
    };
  }

  async findAll(page = 1, limit = 20) {
    const start = performance.now();
    const skip = (page - 1) * limit;

    const posts = await this.prisma.post.findMany({
      orderBy: { id: 'asc' },
      skip,
      take: limit,
    });

    const durationMs = Number((performance.now() - start).toFixed(2));

    return {
      page,
      limit,
      skip,
      count: posts.length,
      durationMs,
      posts,
    };
  }

  async getIndexTradeoffs() {
    // 1. Disk Space Cost: Table size vs Index size
    const storage = await this.prisma.$queryRaw<
      Array<{ table_size: string; indexes_size: string; total_size: string }>
    >`
      SELECT
        pg_size_pretty(pg_relation_size('posts')) AS table_size,
        pg_size_pretty(pg_indexes_size('posts')) AS indexes_size,
        pg_size_pretty(pg_total_relation_size('posts')) AS total_size
    `;

    // 2. Low-cardinality query (20% of rows match -> index not useful)
    const lowCardinalityPlan = await this.prisma.$queryRawUnsafe<
      Array<{ 'QUERY PLAN': string }>
    >("EXPLAIN ANALYZE SELECT * FROM posts WHERE category = 'databases'");

    // 3. Leading wildcard on indexed column (slug HAS posts_slug_idx, but Postgres CANNOT use it!)
    const wildcardPlan = await this.prisma.$queryRawUnsafe<
      Array<{ 'QUERY PLAN': string }>
    >("EXPLAIN ANALYZE SELECT * FROM posts WHERE slug LIKE '%85000'");

    return {
      storageCost: storage[0],
      whereIndexNotNeeded: {
        query: "WHERE category = 'databases' (20% of table)",
        reason:
          'Low cardinality — reading ~20,000 rows sequentially is cheaper than jumping through an index.',
        queryPlan: lowCardinalityPlan.map((r) => r['QUERY PLAN']),
      },
      whereIndexBreaks: {
        query: "WHERE slug LIKE '%85000' (leading wildcard on indexed column)",
        reason:
          'B-Tree indexes are sorted left-to-right; leading % disables posts_slug_idx and forces Seq Scan.',
        queryPlan: wildcardPlan.map((r) => r['QUERY PLAN']),
      },
    };
  }

  async testCompositeIndex() {
    // Query A: Uses left-most column (category) + second column (views) -> USES composite index!
    const withLeftColumn = await this.prisma.$queryRawUnsafe<
      Array<{ 'QUERY PLAN': string }>
    >(
      "EXPLAIN ANALYZE SELECT * FROM posts WHERE category = 'databases' AND views > 49500",
    );

    // Query B: Skips left-most column (only filters by views) -> IGNORES composite index (Seq Scan)!
    const withoutLeftColumn = await this.prisma.$queryRawUnsafe<
      Array<{ 'QUERY PLAN': string }>
    >('EXPLAIN ANALYZE SELECT * FROM posts WHERE views > 49500');

    return {
      compositeIndex: '@@index([category, views])',
      queryWithLeftColumn: {
        sql: "WHERE category = 'databases' AND views > 49500",
        expected: 'Uses posts_category_views_idx (Index Scan / Bitmap Index Scan)',
        queryPlan: withLeftColumn.map((r) => r['QUERY PLAN']),
      },
      queryWithoutLeftColumn: {
        sql: 'WHERE views > 49500 (skips category)',
        expected: 'Ignores composite index -> Seq Scan (Left-Most Prefix Rule)',
        queryPlan: withoutLeftColumn.map((r) => r['QUERY PLAN']),
      },
    };
  }

  async comparePagination(offset = 90_000, limit = 20) {
    // 1. OFFSET pagination (must scan & discard `offset` rows)
    const offsetStart = performance.now();
    const offsetPosts = await this.prisma.post.findMany({
      orderBy: { id: 'asc' },
      skip: offset,
      take: limit,
      select: { id: true, title: true },
    });
    const offsetAppMs = Number((performance.now() - offsetStart).toFixed(2));

    // 2. CURSOR pagination (jumps straight to id > offset using posts_pkey B-Tree)
    const cursorStart = performance.now();
    const cursorPosts = await this.prisma.post.findMany({
      where: { id: { gt: offset } },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true, title: true },
    });
    const cursorAppMs = Number((performance.now() - cursorStart).toFixed(2));

    // Run EXPLAIN ANALYZE on both queries
    const [offsetPlan, cursorPlan] = await Promise.all([
      this.prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
        'EXPLAIN ANALYZE SELECT id, title FROM posts ORDER BY id ASC LIMIT $1 OFFSET $2',
        limit,
        offset,
      ),
      this.prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
        'EXPLAIN ANALYZE SELECT id, title FROM posts WHERE id > $1 ORDER BY id ASC LIMIT $2',
        offset,
        limit,
      ),
    ]);

    return {
      depth: offset,
      limit,
      offsetPagination: {
        appDurationMs: offsetAppMs,
        firstId: offsetPosts[0]?.id ?? null,
        lastId: offsetPosts[offsetPosts.length - 1]?.id ?? null,
        queryPlan: offsetPlan.map((r) => r['QUERY PLAN']),
      },
      cursorPagination: {
        appDurationMs: cursorAppMs,
        firstId: cursorPosts[0]?.id ?? null,
        lastId: cursorPosts[cursorPosts.length - 1]?.id ?? null,
        nextCursor: cursorPosts[cursorPosts.length - 1]?.id ?? null,
        queryPlan: cursorPlan.map((r) => r['QUERY PLAN']),
      },
    };
  }
}