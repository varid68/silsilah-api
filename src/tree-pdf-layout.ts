import { childrenOf, type FamilyGraph, type Gender, type Person } from '@silsilah/family';

/** Layout of the family tree PDF. Pure: no PDF library, so it can be tested on its own. All sizes are CSS pixels. */

export interface PdfPerson {
  name: string;
  deceased: boolean;
  /** A descendant (dark box) or a spouse who married in (light box). */
  kind: 'child' | 'inlaw';
  gender: Gender | null;
}

export interface PdfBox {
  x: number;
  y: number;
  width: number;
  person: PdfPerson;
}

export interface PdfLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface TreePdfLayout {
  pageWidth: number;
  pageHeight: number;
  /** A4 landscape unless the tree is too big: then the page grows and stays one page. */
  isA4: boolean;
  boxHeight: number;
  nameFontSize: number;
  nameLineHeight: number;
  boxes: PdfBox[];
  lines: PdfLine[];
  counts: { anak: number; menantu: number; cucu: number; 'cucu menantu': number; cicit: number };
  headName: string;
  headDeceased: boolean;
}

/** A person with their spouses and the descendants shown below them. */
interface FamilyNode {
  person: Person;
  spouses: Person[];
  children: FamilyNode[];
}

const A4_WIDTH = 1123;
const A4_HEIGHT = 794;
export const PAGE_MARGIN = 35;
const TOP_BOX_WIDTH = 112;
const TOP_GAP = 22;
/** How far the header and the tree sit higher than the template's top margin. */
export const TOP_TRIM = 30;
/** The PDF shows the head, the children, the grandchildren and the great-grandchildren. */
const LEVELS_BELOW_HEAD = 3;

export const isDeceased = (person: Person) =>
  Boolean(person.annotations?.some(mark => mark.trim().toUpperCase() === 'W'));

/** The name without the "(W)" mark the source data puts on deceased members. */
export const displayName = (name: string) => name.replace(/\s*\(W\)/gi, '').trim();

function toPdfPerson(person: Person, kind: PdfPerson['kind']): PdfPerson {
  return {
    name: displayName(person.name),
    deceased: isDeceased(person),
    kind,
    gender: person.gender ?? null,
  };
}

function spousesOf(graph: FamilyGraph, personId: string): Person[] {
  const peopleById = new Map(graph.people.map(person => [person.id, person]));
  const spouses = new Map<string, Person>();
  const unions = graph.unions
    .filter(union => union.partnerIds.includes(personId))
    .sort((a, b) => a.position - b.position);

  for (const union of unions) {
    for (const partnerId of union.partnerIds) {
      const partner = peopleById.get(partnerId);

      if (partner && partner.id !== personId) {
        spouses.set(partner.id, partner);
      }
    }
  }

  return [...spouses.values()];
}

function buildNode(graph: FamilyGraph, person: Person, levelsLeft: number): FamilyNode {
  if (levelsLeft === 0) {
    return { person, spouses: [], children: [] };
  }

  return {
    person,
    spouses: spousesOf(graph, person.id),
    children: childrenOf(graph, person.id).map(child => buildNode(graph, child, levelsLeft - 1)),
  };
}

function rowsInColumn(child: FamilyNode): number {
  return child.children.reduce((rows, grandchild) => rows + 1 + grandchild.children.length, 0);
}

/**
 * Lays out the tree of `head`: the head and spouses on top, one column per child, the
 * grandchildren stacked in each column and the great-grandchildren indented below their parent.
 * `head` must have at least one child.
 */
export function buildTreePdfLayout(graph: FamilyGraph, head: Person): TreePdfLayout {
  const root = buildNode(graph, head, LEVELS_BELOW_HEAD);
  const children = root.children;

  const headPerson = toPdfPerson(root.person, 'child');
  const spousePeople = root.spouses.map(spouse => toPdfPerson(spouse, 'inlaw'));
  // With several spouses the first one stands on the left of the head, the others on the right.
  const topPeople =
    spousePeople.length > 1 ? [spousePeople[0], headPerson, ...spousePeople.slice(1)] : [headPerson, ...spousePeople];

  const columnCount = children.length;
  const longestColumn = Math.max(...children.map(rowsInColumn));
  const widestRow = Math.max(...children.map(child => 1 + child.spouses.length));
  const isBig = columnCount > 5 || longestColumn > 10 || widestRow > 2; // too much for A4: grow the page instead
  let pageWidth = A4_WIDTH;
  let pageHeight = A4_HEIGHT;

  const usableWidth = pageWidth - 2 * PAGE_MARGIN;
  const columnGap = columnCount <= 4 || isBig ? 10 : 8;
  const columnWidth = isBig ? 226 : Math.min(226, (usableWidth - (columnCount - 1) * columnGap) / columnCount);
  const isRoomy = columnWidth >= 226;
  const boxOffset = isRoomy ? 20 : 16; // where boxes start inside a column
  const coupleGap = isRoomy ? 14 : 12;
  const boxWidth = (columnWidth - boxOffset - coupleGap) / 2;
  const coupleWidth = 2 * boxWidth + coupleGap;
  const trunkOffset = boxOffset - 12; // vertical line on the left of each column
  const cicitLineOffset = boxOffset + 14; // vertical line from a grandchild to its children
  const cicitBoxOffset = boxOffset + 32; // where great-grandchild boxes start

  const isTight = longestColumn > 6 && !isBig;
  let boxHeight = 44;
  let nameFontSize = 12.5;
  let nameLineHeight = 1.15;
  let topRowY = 268 - TOP_TRIM;
  let childrenRowY = 338 - TOP_TRIM;
  let listTopY = 410 - TOP_TRIM;
  let listPitch = 54;

  if (isTight) {
    boxHeight = 40;
    nameFontSize = 11;
    nameLineHeight = 1.12;
    topRowY = 252 - TOP_TRIM;
    childrenRowY = 306 - TOP_TRIM;
    listTopY = 358 - TOP_TRIM;
    listPitch = Math.floor((764 - listTopY - boxHeight) / (longestColumn - 1));
  }

  // Each column is as wide as its widest row (a child with two wives needs three boxes).
  const columnWidths = children.map(child => {
    const spouseCount = child.spouses.length;

    return Math.max(columnWidth, boxOffset + (1 + spouseCount) * boxWidth + spouseCount * coupleGap);
  });
  const columnsWidth = columnWidths.reduce((sum, width) => sum + width, 0) + (columnCount - 1) * columnGap;

  if (isBig) {
    // The page is as high as the longest column; a tree of children only ends at their row.
    const lastRowTop = longestColumn > 0 ? listTopY + (longestColumn - 1) * listPitch : childrenRowY;
    pageWidth = Math.max(pageWidth, Math.ceil(columnsWidth + 2 * PAGE_MARGIN));
    pageHeight = lastRowTop + boxHeight + 56;
  }

  const boxes: PdfBox[] = [];
  const lines: PdfLine[] = [];
  const counts = { anak: 0, menantu: 0, cucu: 0, 'cucu menantu': 0, cicit: 0 };

  const addBox = (x: number, y: number, person: PdfPerson, width = boxWidth) => {
    boxes.push({ x, y, width, person });
  };

  const addLine = (x1: number, y1: number, x2: number, y2: number) => {
    lines.push({ x1, y1, x2, y2 });
  };

  /** The blood relative on the left, the spouses to the right. On tight pages a grandchild without a
   * spouse gets a wider box, so long names fit on two lines. */
  const addCouple = (x: number, y: number, node: FamilyNode, wideSingle = false) => {
    const blood = toPdfPerson(node.person, 'child');

    if (node.spouses.length === 0) {
      addBox(x, y, blood, isTight && wideSingle ? coupleWidth : boxWidth);
      return;
    }

    addBox(x, y, blood);

    node.spouses.forEach((spouse, index) => {
      const spouseX = x + (index + 1) * (boxWidth + coupleGap);
      addBox(spouseX, y, toPdfPerson(spouse, 'inlaw'));
      addLine(spouseX - coupleGap, y + boxHeight / 2, spouseX, y + boxHeight / 2);
    });
  };

  const columnsLeft = (pageWidth - columnsWidth) / 2; // centred on the page
  const columnXs: number[] = [];
  let nextColumnX = columnsLeft;

  for (const width of columnWidths) {
    columnXs.push(nextColumnX);
    nextColumnX += width + columnGap;
  }

  // The top row, centred over the children.
  const childCentres = columnXs.map(x => x + boxOffset + boxWidth / 2);
  const linkX = (childCentres[0] + childCentres[childCentres.length - 1]) / 2; // the children hang from the link between the first two boxes
  const topMidY = topRowY + boxHeight / 2;
  const firstTopX = topPeople.length === 1 ? linkX - TOP_BOX_WIDTH / 2 : linkX - TOP_GAP / 2 - TOP_BOX_WIDTH;

  topPeople.forEach((topPerson, index) => {
    const x = firstTopX + index * (TOP_BOX_WIDTH + TOP_GAP);
    addBox(x, topRowY, topPerson, TOP_BOX_WIDTH);

    if (index > 0) {
      addLine(x - TOP_GAP, topMidY, x, topMidY);
    }
  });

  const busY = (topRowY + boxHeight + childrenRowY) / 2;
  addLine(linkX, topPeople.length > 1 ? topMidY : topRowY + boxHeight, linkX, busY);
  addLine(Math.min(...childCentres, linkX), busY, Math.max(...childCentres, linkX), busY);

  for (const centre of childCentres) {
    addLine(centre, busY, centre, childrenRowY);
  }

  // One column per child.
  children.forEach((child, columnIndex) => {
    const columnX = columnXs[columnIndex];
    counts.anak += 1;
    counts.menantu += child.spouses.length;
    addCouple(columnX + boxOffset, childrenRowY, child);

    if (child.children.length === 0) {
      return;
    }

    const trunkX = columnX + trunkOffset;
    // The trunk leaves the child's box on its left side, like the line into each grandchild.
    const childMidY = childrenRowY + boxHeight / 2;
    addLine(trunkX, childMidY, columnX + boxOffset, childMidY);

    let row = 0;
    let lastGrandchildMidY = childMidY;

    for (const grandchild of child.children) {
      const y = listTopY + row * listPitch;
      counts.cucu += 1;
      counts['cucu menantu'] += grandchild.spouses.length;
      addCouple(columnX + boxOffset, y, grandchild, true);
      addLine(trunkX, y + boxHeight / 2, columnX + boxOffset, y + boxHeight / 2);
      lastGrandchildMidY = y + boxHeight / 2;
      row += 1;

      if (grandchild.children.length === 0) {
        continue;
      }

      const cicitLineX = columnX + cicitLineOffset;
      const cicitWidth = isTight ? columnWidth - cicitBoxOffset - 4 : boxWidth;
      let lastCicitMidY = 0;

      for (const great of grandchild.children) {
        const cicitY = listTopY + row * listPitch;
        counts.cicit += 1;
        addBox(columnX + cicitBoxOffset, cicitY, toPdfPerson(great.person, 'child'), cicitWidth);
        addLine(cicitLineX, cicitY + boxHeight / 2, columnX + cicitBoxOffset, cicitY + boxHeight / 2);
        lastCicitMidY = cicitY + boxHeight / 2;
        row += 1;
      }

      addLine(cicitLineX, y + boxHeight, cicitLineX, lastCicitMidY);
    }

    addLine(trunkX, childMidY, trunkX, lastGrandchildMidY);
  });

  return {
    pageWidth,
    pageHeight,
    isA4: !isBig,
    boxHeight,
    nameFontSize,
    nameLineHeight,
    boxes,
    lines,
    counts,
    headName: headPerson.name,
    headDeceased: headPerson.deceased,
  };
}
