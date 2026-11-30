const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

async function main() {
  const invalid = await prisma.tag.findMany({
    where: {
      OR: [
        { title: null },
        { title: "" }
      ]
    }
  });
  console.log("Found invalid tags:", invalid);

  const deleted = await prisma.tag.deleteMany({
    where: {
      OR: [
        { title: null },
        { title: "" }
      ]
    }
  });
  console.log("Deleted invalid tags:", deleted);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
