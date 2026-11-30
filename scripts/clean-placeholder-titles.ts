import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('Searching for videos with "Placeholder Video" in title...');

  // Search case-insensitively or with variations
  const videos = await prisma.video.findMany({
    where: {
      OR: [
        { title: { contains: 'Placeholder Video' } },
        { title: { contains: 'placeholder video' } },
        { title: { contains: 'Placeholder video' } },
        { title: { contains: 'placeholder Video' } },
      ],
    },
    select: { id: true, title: true },
  });

  console.log(`Found ${videos.length} videos matching "Placeholder Video" in Video table.`);
  for (const v of videos.slice(0, 5)) {
    console.log(`  Sample: ID ${v.id} -> "${v.title}"`);
  }

  const updatedVideos = await prisma.video.updateMany({
    where: {
      OR: [
        { title: { contains: 'Placeholder Video' } },
        { title: { contains: 'placeholder video' } },
        { title: { contains: 'Placeholder video' } },
        { title: { contains: 'placeholder Video' } },
      ],
    },
    data: {
      title: null,
    },
  });

  console.log(`Updated ${updatedVideos.count} videos in Video table (title set to null).`);

  // Also check NewVideo table just in case
  const newVideos = await prisma.newVideo.findMany({
    where: {
      OR: [
        { title: { contains: 'Placeholder Video' } },
        { title: { contains: 'placeholder video' } },
        { title: { contains: 'Placeholder video' } },
        { title: { contains: 'placeholder Video' } },
      ],
    },
    select: { id: true, title: true },
  });

  console.log(`Found ${newVideos.length} videos matching "Placeholder Video" in NewVideo table.`);

  if (newVideos.length > 0) {
    const updatedNewVideos = await prisma.newVideo.updateMany({
      where: {
        OR: [
          { title: { contains: 'Placeholder Video' } },
          { title: { contains: 'placeholder video' } },
          { title: { contains: 'Placeholder video' } },
          { title: { contains: 'placeholder Video' } },
        ],
      },
      data: {
        title: null,
      },
    });
    console.log(`Updated ${updatedNewVideos.count} videos in NewVideo table (title set to null).`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
