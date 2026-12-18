import type { FamilyGraph, Gender, Person } from '@silsilah/family';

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

/** A short line of text; `x` is its left edge and `y` the middle of its line. */
export interface PdfLabel {
  x: number;
  y: number;
  text: string;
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
  /** "Anak dari ..." above each group of children in a column whose member has more than one spouse. */
  labels: PdfLabel[];
  counts: { anak: number; menantu: number; cucu: number; 'cucu menantu': number; cicit: number };
  headName: string;
  headDeceased: boolean;
}

/** The children a person has with one spouse (`null` when the union records no spouse). */
interface ChildGroup {
  spouse: Person | null;
  children: FamilyNode[];
}

/** A person with their spouses and the descendants shown below them. */
interface FamilyNode {
  person: Person;
  spouses: Person[];
  /** All children, in the order of the groups. */
  children: FamilyNode[];
  /** The same children, split by the spouse they were born to. */
  groups: ChildGroup[];
}

/** The height of an "Anak dari ..." line, in rows of the list. */
const LABEL_ROWS = 0.5;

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

/** The children of a person, grouped by the union (so by the spouse) they were born in. */
function childGroupsOf(graph: FamilyGraph, person: Person): { spouse: Person | null; children: Person[] }[] {
  const peopleById = new Map(graph.people.map(member => [member.id, member]));
  const unions = graph.unions
    .filter(union => union.partnerIds.includes(person.id))
    .sort((a, b) => a.position - b.position);
  const seen = new Set<string>();
  const groups: { spouse: Person | null; children: Person[] }[] = [];

  for (const union of unions) {
    const spouseId = union.partnerIds.find(partnerId => partnerId !== person.id);
    const children: Person[] = [];
    const links = graph.childLinks
      .filter(link => link.unionId === union.id)
      .sort((a, b) => a.position - b.position);

    for (const link of links) {
      const child = peopleById.get(link.childId);

      if (child && !seen.has(child.id)) {
        seen.add(child.id);
        children.push(child);
      }
    }

    if (children.length > 0) {
      groups.push({ spouse: (spouseId && peopleById.get(spouseId)) || null, children });
    }
  }

  return groups;
}

function buildNode(graph: FamilyGraph, person: Person, levelsLeft: number): FamilyNode {
  if (levelsLeft === 0) {
    return { person, spouses: [], children: [], groups: [] };
  }

  const groups = childGroupsOf(graph, person).map(group => ({
    spouse: group.spouse,
    children: group.children.map(child => buildNode(graph, child, levelsLeft - 1)),
  }));

  return {
    person,
    spouses: spousesOf(graph, person.id),
    children: groups.flatMap(group => group.children),
    groups,
  };
}

/** With more than one spouse it is not clear whose children are whose, so each group gets a line saying it. */
function groupsToLabel(node: FamilyNode): ChildGroup[] {
  return node.spouses.length > 1 ? node.groups.filter(group => group.spouse !== null) : [];
}

function rowsInColumn(child: FamilyNode): number {
  const ownLabels = groupsToLabel(child).length * LABEL_ROWS;

  return child.children.reduce(
    (rows, grandchild) =>
      rows + 1 + grandchild.children.length + groupsToLabel(grandchild).length * LABEL_ROWS,
    ownLabels,
  );
}

/** The most spouses a child or one of their children has: that row decides how wide the column is. */
function spousesInWidestRow(child: FamilyNode): number {
  return Math.max(child.spouses.length, ...child.children.map(grandchild => grandchild.spouses.length));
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
  const widestRow = Math.max(...children.map(child => 1 + spousesInWidestRow(child)));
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
    const spouseCount = spousesInWidestRow(child);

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
  const labels: PdfLabel[] = [];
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

  // The top row. The children hang from the line between the head and the spouse they were born to.
  const childCentres = columnXs.map(x => x + boxOffset + boxWidth / 2);
  const topMidY = topRowY + boxHeight / 2;
  const linkDistance = TOP_BOX_WIDTH + TOP_GAP;

  /** Where the line between top box `index` and the next one is, seen from the first top box. */
  const linkOffset = (index: number) =>
    topPeople.length === 1 ? TOP_BOX_WIDTH / 2 : TOP_BOX_WIDTH + TOP_GAP / 2 + index * linkDistance;

  const bornToKnownSpouses =
    root.spouses.length === 2 &&
    root.groups.every(group => group.spouse !== null && root.spouses.some(spouse => spouse.id === group.spouse?.id));
  let hangs: { linkIndex: number; centres: number[] }[] = [{ linkIndex: 0, centres: childCentres }];

  if (bornToKnownSpouses) {
    let nextColumn = 0;

    hangs = root.groups
      .map(group => ({
        linkIndex: root.spouses.findIndex(spouse => spouse.id === group.spouse?.id),
        centres: group.children.map(() => childCentres[nextColumn++]),
      }))
      .sort((a, b) => a.linkIndex - b.linkIndex);
  }

  let firstTopX = 0;

  if (hangs.length === 2) {
    // Both spouses have children: the head stands on the boundary between the two groups, so the two
    // lines to the children never run into each other.
    const boundary = (hangs[0].centres[hangs[0].centres.length - 1] + hangs[1].centres[0]) / 2;
    firstTopX = boundary - linkDistance / 2 - linkOffset(0);
  } else {
    const centres = hangs[0].centres;
    firstTopX = (centres[0] + centres[centres.length - 1]) / 2 - linkOffset(hangs[0].linkIndex);
  }

  topPeople.forEach((topPerson, index) => {
    const x = firstTopX + index * linkDistance;
    addBox(x, topRowY, topPerson, TOP_BOX_WIDTH);

    if (index > 0) {
      addLine(x - TOP_GAP, topMidY, x, topMidY);
    }
  });

  const busY = (topRowY + boxHeight + childrenRowY) / 2;

  for (const hang of hangs) {
    const linkX = firstTopX + linkOffset(hang.linkIndex);

    addLine(linkX, topPeople.length > 1 ? topMidY : topRowY + boxHeight, linkX, busY);
    addLine(Math.min(...hang.centres, linkX), busY, Math.max(...hang.centres, linkX), busY);

    for (const centre of hang.centres) {
      addLine(centre, busY, centre, childrenRowY);
    }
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

    let row = 0; // a position in the list; an "Anak dari ..." line takes half a row
    let lastGrandchildMidY = childMidY;
    let previousBottom = childrenRowY + boxHeight;

    /** Puts "Anak dari ..." in the space between the box above and the next row. */
    const addGroupLabel = (x: number, spouse: Person) => {
      row += LABEL_ROWS;
      const nextTop = listTopY + row * listPitch;
      labels.push({ x, y: (previousBottom + nextTop) / 2, text: `Anak dari ${displayName(spouse.name)}` });
    };

    const labelGroups = (node: FamilyNode) => new Set(groupsToLabel(node));

    const childLabelGroups = labelGroups(child);

    for (const childGroup of child.groups) {
      if (childLabelGroups.has(childGroup) && childGroup.spouse) {
        addGroupLabel(columnX + boxOffset, childGroup.spouse);
      }

      for (const grandchild of childGroup.children) {
        const y = listTopY + row * listPitch;
        counts.cucu += 1;
        counts['cucu menantu'] += grandchild.spouses.length;
        addCouple(columnX + boxOffset, y, grandchild, true);
        addLine(trunkX, y + boxHeight / 2, columnX + boxOffset, y + boxHeight / 2);
        lastGrandchildMidY = y + boxHeight / 2;
        previousBottom = y + boxHeight;
        row += 1;

        if (grandchild.children.length === 0) {
          continue;
        }

        const cicitLineX = columnX + cicitLineOffset;
        const cicitWidth = isTight ? columnWidth - cicitBoxOffset - 4 : boxWidth;
        const grandchildLabelGroups = labelGroups(grandchild);
        let lastCicitMidY = 0;

        for (const grandchildGroup of grandchild.groups) {
          if (grandchildLabelGroups.has(grandchildGroup) && grandchildGroup.spouse) {
            addGroupLabel(columnX + cicitBoxOffset, grandchildGroup.spouse);
          }

          for (const great of grandchildGroup.children) {
            const cicitY = listTopY + row * listPitch;
            counts.cicit += 1;
            addBox(columnX + cicitBoxOffset, cicitY, toPdfPerson(great.person, 'child'), cicitWidth);
            addLine(cicitLineX, cicitY + boxHeight / 2, columnX + cicitBoxOffset, cicitY + boxHeight / 2);
            lastCicitMidY = cicitY + boxHeight / 2;
            previousBottom = cicitY + boxHeight;
            row += 1;
          }
        }

        addLine(cicitLineX, y + boxHeight, cicitLineX, lastCicitMidY);
      }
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
    labels,
    counts,
    headName: headPerson.name,
    headDeceased: headPerson.deceased,
  };
}
