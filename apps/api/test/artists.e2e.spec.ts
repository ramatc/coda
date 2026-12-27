import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { verifyToken } from "@clerk/backend";
import { AppModule } from "../src/app.module.js";
import { PrismaService } from "../src/prisma/prisma.service.js";

vi.mock("@clerk/backend", () => ({ verifyToken: vi.fn() }));
const mockedVerifyToken = vi.mocked(verifyToken);

const VIEWER_CLERK = "user_viewer";
const VIEWER_ID = "22222222-2222-4222-8222-222222222222";
const ARTIST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALBUM_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UNKNOWN_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

/** Narrow Prisma surface `GET /artists/:id` touches; only VIEWER has a rating. */
function stubPrisma() {
  const client = {
    artist: {
      async findUnique(args: { where: { id: string } }) {
        return args.where.id === ARTIST_ID
          ? {
              id: ARTIST_ID,
              name: "Radiohead",
              imageUrl: null,
              spotifyId: "sp",
            }
          : null;
      },
    },
    album: {
      async findMany() {
        return [
          {
            id: ALBUM_ID,
            title: "OK Computer",
            coverUrl: null,
            releaseDate: null,
            genres: [],
          },
        ];
      },
    },
    rating: {
      async groupBy() {
        return [{ albumId: ALBUM_ID, _avg: { score: 9 }, _count: { _all: 1 } }];
      },
      async findMany(args: { where: { userId: string } }) {
        return args.where.userId === VIEWER_ID
          ? [{ albumId: ALBUM_ID, score: 9 }]
          : [];
      },
    },
    review: {
      async findMany() {
        return [];
      },
    },
    user: {
      async findUnique(args: { where: { clerkUserId: string } }) {
        return args.where.clerkUserId === VIEWER_CLERK
          ? { id: VIEWER_ID }
          : null;
      },
    },
    listen: {
      async findMany() {
        return [];
      },
    },
    wantToListen: {
      async findMany() {
        return [];
      },
    },
  };
  return { client } as unknown as PrismaService;
}

describe("Artists API (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(stubPrisma())
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mockedVerifyToken.mockReset();
  });

  it("serves an anonymous caller with viewer null and a non-shareable cache policy", async () => {
    const res = await request(app.getHttpServer()).get(`/artists/${ARTIST_ID}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      name: "Radiohead",
      albumCount: 1,
      viewer: null,
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["vary"]).toContain("Authorization");
    expect(mockedVerifyToken).not.toHaveBeenCalled();
  });

  it("adds the signed-in caller's viewer block on the same route", async () => {
    mockedVerifyToken.mockResolvedValue({
      sub: VIEWER_CLERK,
      sid: "sess_1",
    } as Awaited<ReturnType<typeof verifyToken>>);
    const res = await request(app.getHttpServer())
      .get(`/artists/${ARTIST_ID}`)
      .set("Authorization", "Bearer valid.jwt.token");
    expect(res.status).toBe(200);
    expect(res.body.viewer).toMatchObject({
      listenedCount: 1,
      averageScore: 9,
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("degrades an invalid token to anonymous", async () => {
    mockedVerifyToken.mockRejectedValue(new Error("expired"));
    const res = await request(app.getHttpServer())
      .get(`/artists/${ARTIST_ID}`)
      .set("Authorization", "Bearer bad");
    expect(res.status).toBe(200);
    expect(res.body.viewer).toBeNull();
  });

  it("answers 404 for an unknown artist and 400 for a malformed id", async () => {
    const server = request(app.getHttpServer());
    expect((await server.get(`/artists/${UNKNOWN_ID}`)).status).toBe(404);
    expect((await server.get(`/artists/not-a-uuid`)).status).toBe(400);
  });

  it("serves the discography publicly and keeps personal filters behind a session", async () => {
    const server = request(app.getHttpServer());
    const res = await server.get(`/artists/${ARTIST_ID}/albums?sort=oldest`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 1, nextCursor: null });
    expect(res.body.items[0]).toMatchObject({ id: ALBUM_ID, viewer: null });
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(
      (await server.get(`/artists/${ARTIST_ID}/albums?filter=unheard`)).status,
    ).toBe(401);
    expect(
      (await server.get(`/artists/${ARTIST_ID}/albums?sort=loudest`)).status,
    ).toBe(400);
  });

  it("filters the discography for a signed-in caller", async () => {
    mockedVerifyToken.mockResolvedValue({
      sub: VIEWER_CLERK,
      sid: "sess_1",
    } as Awaited<ReturnType<typeof verifyToken>>);
    const res = await request(app.getHttpServer())
      .get(`/artists/${ARTIST_ID}/albums?filter=listened`)
      .set("Authorization", "Bearer valid.jwt.token");
    expect(res.status).toBe(200);
    expect(res.body.items[0].viewer).toEqual({
      resolved: true,
      score: 9,
      wantToListenId: null,
    });
  });
});
