'use strict';

const { getDb } = require('./db');
const { isoDateOffset } = require('./utils');

function clearAllTables(db) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    DELETE FROM order_steps;
    DELETE FROM progress_logs;
    DELETE FROM machines;
    DELETE FROM assembly_requirements;
    DELETE FROM work_orders;
    DELETE FROM stock_movements;
    DELETE FROM item_variants;
    DELETE FROM inventory_items;
    DELETE FROM categories;
    DELETE FROM employees;
    DELETE FROM sqlite_sequence;
    PRAGMA foreign_keys = ON;
  `);
}

// Runs on every start, so existing databases get these too without a reset
function ensureMiscSubcategories(db) {
  const misc = db.prepare("SELECT id FROM categories WHERE slug = 'miscellaneous'").get();
  if (!misc) return;
  const exists = db.prepare('SELECT 1 FROM categories WHERE parent_id = ? AND lower(name) = lower(?)');
  const insert = db.prepare('INSERT OR IGNORE INTO categories (parent_id, name, slug, sort_order) VALUES (?, ?, ?, ?)');
  ['Air Filter', 'Air Cooler', 'Air Breather', 'Temperature Sensor', 'Level Gauge', 'Pressure Gauge', 'Suction Strainer', 'Hose Pipes', 'Accumulator']
    .forEach((name, i) => {
      if (!exists.get(misc.id, name)) insert.run(misc.id, name, `misc-${name.toLowerCase().replace(/ /g, '-')}`, 61 + i);
    });
}

function ensureSeeded({ force = false } = {}) {
  const db = getDb();
  const count = db.prepare('SELECT COUNT(*) AS c FROM categories').get().c;
  if (count > 0 && !force) {
    ensureMiscSubcategories(db);
    return false;
  }
  if (force) clearAllTables(db);

  const insertCat = db.prepare(`
    INSERT INTO categories (parent_id, name, slug, description, spec_template_json, sort_order)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertItem = db.prepare(`
    INSERT INTO inventory_items (category_id, name, item_code, unit, supplier, location, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertVariant = db.prepare(`
    INSERT INTO item_variants (item_id, sku, label, specs_json, qty_on_hand, reorder_threshold, unit_cost, needs_reorder_flag, ordered_qty, ordered_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertMovement = db.prepare(`
    INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_no, note, actor_role, actor_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
  `);
  const insertEmployee = db.prepare(`
    INSERT INTO employees (name, role_title, app_role, shift) VALUES (?, ?, ?, ?)
  `);
  const insertOrder = db.prepare(`
    INSERT INTO work_orders (order_no, customer_name, product_type, product_spec, quantity, due_date, priority, status, qc_notes, ready_at, dispatched_at, dispatch_ref)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertReq = db.prepare(`
    INSERT INTO assembly_requirements (order_id, variant_id, qty_needed) VALUES (?, ?, ?)
  `);
  const insertMachine = db.prepare(`
    INSERT INTO machines (code, display_name, group_name, order_id, employee_id, current_task, progress_pct, status, delay_reason, delay_notes, target_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertLog = db.prepare(`
    INSERT INTO progress_logs (machine_id, order_id, employee_name, progress_pct, status, delay_reason, notes, logged_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
  `);

  db.exec('BEGIN');
  try {
    // --- 1. Hierarchical Categories ---
    const catMotors = insertCat.run(null, 'Motors', 'motors', '3-Phase electric motors (1 to 50 HP, custom mount types)', JSON.stringify(['HP', 'Mount Type', 'RPM / Phase', 'Make']), 10).lastInsertRowid;
    const catTanks = insertCat.run(null, 'Tanks', 'tanks', 'Custom-size hydraulic power pack oil tanks', JSON.stringify(['Dimensions (L×W×H mm)', 'Capacity', 'Thickness', 'Finish']), 20).lastInsertRowid;

    const catSteel = insertCat.run(null, 'Steel Forms', 'steel-forms', 'Raw steel sections, pipes, rods & plates', JSON.stringify(['Size / Dimension', 'Grade', 'Length']), 30).lastInsertRowid;
    const catPipe = insertCat.run(catSteel, 'Pipe', 'steel-pipe', 'ST52 honed seamless tubes & hydraulic pipes', JSON.stringify(['ID / OD (mm)', 'Grade', 'Wall Thickness']), 31).lastInsertRowid;
    const catRod = insertCat.run(catSteel, 'Rod', 'steel-rod', 'Hard chrome-plated piston rods & bright bars', JSON.stringify(['Diameter (mm)', 'Grade', 'Plating']), 32).lastInsertRowid;
    const catSquare = insertCat.run(catSteel, 'Square', 'steel-square', 'MS & EN8 square solid bars', JSON.stringify(['Section (mm)', 'Grade']), 33).lastInsertRowid;
    const catAngle = insertCat.run(catSteel, 'Angle', 'steel-angle', 'Structural MS angles for power pack frames', JSON.stringify(['Section (mm)', 'Thickness', 'Grade']), 34).lastInsertRowid;
    const catRect = insertCat.run(catSteel, 'Rectangle', 'steel-rectangle', 'Rectangular tubes & flats', JSON.stringify(['Size (mm)', 'Thickness', 'Grade']), 35).lastInsertRowid;
    const catHex = insertCat.run(catSteel, 'Hex', 'steel-hex', 'EN8 / EN24 hex bars for fittings & nuts', JSON.stringify(['A/F Size (mm)', 'Grade']), 36).lastInsertRowid;
    const catPlates = insertCat.run(catSteel, 'Plates', 'steel-plates', 'MS & boiler plates for base, flanges & end caps', JSON.stringify(['Thickness (mm)', 'Grade', 'Sheet Size']), 37).lastInsertRowid;

    const catCyl = insertCat.run(null, 'Cylinders', 'cylinders', 'Cylinder seals, castings & iron sub-parts', JSON.stringify(['Bore / Rod (mm)', 'Type']), 40).lastInsertRowid;
    const catSeals = insertCat.run(catCyl, 'Cylinder Seals', 'cylinder-seals', 'PU U-cup, wiper, piston & O-ring seal kits', JSON.stringify(['Bore × Rod (mm)', 'Material', 'Pressure Rating']), 41).lastInsertRowid;
    const catIron = insertCat.run(catCyl, 'Cylinder Iron', 'cylinder-iron', 'Forged clevis caps, glands, pistons & castings', JSON.stringify(['Bore Size (mm)', 'Part Type', 'Material']), 42).lastInsertRowid;

    const catPP = insertCat.run(null, 'Power Pack Components', 'power-pack', 'Pumps, valves, manifolds & fittings', JSON.stringify(['Size / Model', 'Flow / Rating']), 50).lastInsertRowid;
    const catPumps = insertCat.run(catPP, 'Pumps', 'pp-pumps', 'Gear pumps, vane pumps & piston pumps', JSON.stringify(['Flow (LPM)', 'Pump Type', 'Mount / Shaft']), 51).lastInsertRowid;
    const catValves = insertCat.run(catPP, 'Valves', 'pp-valves', 'DCV, relief, flow control & check valves', JSON.stringify(['Valve Type', 'Size', 'Actuation']), 52).lastInsertRowid;
    const catManifolds = insertCat.run(catPP, 'Manifolds', 'pp-manifolds', 'CETOP / NG manifolds in 01, 03, 04, 06 sizes', JSON.stringify(['Manifold Size', 'Stations', 'Material']), 53).lastInsertRowid;
    const catFittings = insertCat.run(catPP, 'Fittings', 'pp-fittings', 'BSP adaptors, hoses, flanges & couplings', JSON.stringify(['Thread / Size', 'Type', 'Pressure']), 54).lastInsertRowid;

    const catMisc = insertCat.run(null, 'Miscellaneous', 'miscellaneous', 'Hydraulic oil, filters, gauges, breathers, fasteners', JSON.stringify(['Spec / Size', 'Brand']), 60).lastInsertRowid;

    // --- 2. Inventory Items & Variants ---
    const variantIds = {};
    function addVar(itemId, key, sku, label, specs, qty, threshold, cost, manualFlag = 0, orderedQty = 0) {
      const id = insertVariant.run(
        itemId, sku, label, JSON.stringify(specs), qty, threshold, cost, manualFlag, orderedQty,
        orderedQty > 0 ? new Date().toISOString() : null
      ).lastInsertRowid;
      variantIds[key] = id;
      return id;
    }

    // Motors (HP 1 to 50 sample range + Foot Flange / Flange / Foot mounts)
    const itemMotor = insertItem.run(catMotors, '3-Phase Electric Motor', 'MTR-3P', 'pcs', 'Crompton / Bharat Bijlee Dealer', 'Bay A · Rack 1', 'Custom HP 1–50 & mount specs can be added via Quick Add').lastInsertRowid;
    addVar(itemMotor, 'm1',   'MTR-1HP-FF',  '1 HP · Foot Flange',  { HP: '1',   'Mount Type': 'Foot Flange', 'RPM / Phase': '1440 / 3Φ', Make: 'Crompton' }, 5, 3, 5400);
    addVar(itemMotor, 'm2',   'MTR-2HP-FL',  '2 HP · Flange',       { HP: '2',   'Mount Type': 'Flange',      'RPM / Phase': '1440 / 3Φ', Make: 'Crompton' }, 4, 3, 7200);
    addVar(itemMotor, 'm3',   'MTR-3HP-FF',  '3 HP · Foot Flange',  { HP: '3',   'Mount Type': 'Foot Flange', 'RPM / Phase': '1440 / 3Φ', Make: 'Bharat Bijlee' }, 6, 3, 9800);
    addVar(itemMotor, 'm5',   'MTR-5HP-FF',  '5 HP · Foot Flange',  { HP: '5',   'Mount Type': 'Foot Flange', 'RPM / Phase': '1440 / 3Φ', Make: 'Crompton' }, 1, 3, 14500, 0, 2);
    addVar(itemMotor, 'm7_5', 'MTR-7.5HP-FL','7.5 HP · Flange',     { HP: '7.5', 'Mount Type': 'Flange',      'RPM / Phase': '1440 / 3Φ', Make: 'Siemens' }, 2, 2, 21500);
    addVar(itemMotor, 'm10',  'MTR-10HP-FF', '10 HP · Foot Flange', { HP: '10',  'Mount Type': 'Foot Flange', 'RPM / Phase': '1440 / 3Φ', Make: 'Bharat Bijlee' }, 0, 2, 27800, 1);
    addVar(itemMotor, 'm15',  'MTR-15HP-FF', '15 HP · Foot Flange', { HP: '15',  'Mount Type': 'Foot Flange', 'RPM / Phase': '1440 / 3Φ', Make: 'Crompton' }, 2, 2, 38500);
    addVar(itemMotor, 'm20',  'MTR-20HP-FT', '20 HP · Foot',        { HP: '20',  'Mount Type': 'Foot',        'RPM / Phase': '1440 / 3Φ', Make: 'Siemens' }, 1, 1, 49000);
    addVar(itemMotor, 'm30',  'MTR-30HP-FF', '30 HP · Foot Flange', { HP: '30',  'Mount Type': 'Foot Flange', 'RPM / Phase': '1440 / 3Φ', Make: 'Bharat Bijlee' }, 1, 1, 74000);
    addVar(itemMotor, 'm50',  'MTR-50HP-FF', '50 HP · Foot Flange', { HP: '50',  'Mount Type': 'Foot Flange', 'RPM / Phase': '1440 / 3Φ', Make: 'Siemens' }, 1, 1, 118000);

    // Tanks (indefinite custom dimensions)
    const itemTank = insertItem.run(catTanks, 'Hydraulic Oil Tank (Custom Size)', 'TNK-CUST', 'pcs', 'In-House Fabrication', 'Fab Yard · Bay D', 'Supports any custom L×W×H dimensions and capacity').lastInsertRowid;
    addVar(itemTank, 't80',  'TNK-80L',  '600×400×400mm · 80L',   { 'Dimensions (L×W×H mm)': '600×400×400', Capacity: '80L',  Thickness: '3mm MS', Finish: 'Primer + Blue' }, 4, 2, 6800);
    addVar(itemTank, 't200', 'TNK-200L', '900×500×500mm · 200L',  { 'Dimensions (L×W×H mm)': '900×500×500', Capacity: '200L', Thickness: '4mm MS', Finish: 'Epoxy Coat' }, 1, 2, 14500);
    addVar(itemTank, 't420', 'TNK-420L', '1200×650×600mm · 420L', { 'Dimensions (L×W×H mm)': '1200×650×600', Capacity: '420L', Thickness: '5mm MS', Finish: 'Epoxy Coat' }, 1, 1, 26000);
    addVar(itemTank, 't750', 'TNK-750L', '1500×800×700mm · 750L', { 'Dimensions (L×W×H mm)': '1500×800×700', Capacity: '750L', Thickness: '6mm MS', Finish: 'Industrial Grey' }, 0, 1, 41500);

    // Steel Forms
    const itemPipe = insertItem.run(catPipe, 'ST52 Honed Seamless Pipe', 'STL-PIP', 'm', 'Kalyani Seamless Tubes', 'Bay B · Steel Rack', 'Cylinder barrel stock').lastInsertRowid;
    addVar(itemPipe, 'p50',  'PIP-ST52-050', 'ID 50mm · ST52',  { 'ID / OD (mm)': '50 / 60',   Grade: 'ST52 / E355', 'Wall Thickness': '5mm' }, 28, 15, 1350);
    addVar(itemPipe, 'p63',  'PIP-ST52-063', 'ID 63mm · ST52',  { 'ID / OD (mm)': '63 / 75',   Grade: 'ST52 / E355', 'Wall Thickness': '6mm' }, 18, 16, 1850);
    addVar(itemPipe, 'p80',  'PIP-ST52-080', 'ID 80mm · ST52',  { 'ID / OD (mm)': '80 / 95',   Grade: 'ST52 / E355', 'Wall Thickness': '7.5mm' }, 6, 18, 2450);
    addVar(itemPipe, 'p100', 'PIP-ST52-100', 'ID 100mm · ST52', { 'ID / OD (mm)': '100 / 120', Grade: 'ST52 / E355', 'Wall Thickness': '10mm' }, 11, 10, 3450);

    const itemRod = insertItem.run(catRod, 'Hard Chrome-Plated Piston Rod', 'STL-ROD', 'm', 'Precision Chrome India', 'Bay B · Rod Stand', '25 micron hard chrome').lastInsertRowid;
    addVar(itemRod, 'r28', 'ROD-CR-028', 'Ø28mm · EN8', { 'Diameter (mm)': '28', Grade: 'EN8 / C45', Plating: 'Hard Chrome' }, 24, 12, 980);
    addVar(itemRod, 'r35', 'ROD-CR-035', 'Ø35mm · C45', { 'Diameter (mm)': '35', Grade: 'C45', Plating: 'Hard Chrome' }, 16, 14, 1320);
    addVar(itemRod, 'r45', 'ROD-CR-045', 'Ø45mm · EN8', { 'Diameter (mm)': '45', Grade: 'EN8', Plating: 'Hard Chrome' }, 5, 16, 1980);
    addVar(itemRod, 'r63', 'ROD-CR-063', 'Ø63mm · EN8', { 'Diameter (mm)': '63', Grade: 'EN8', Plating: 'Hard Chrome' }, 9, 8, 2950);

    const itemSq = insertItem.run(catSquare, 'MS Square Solid Bar', 'STL-SQR', 'kg', 'Bharat Steel Traders', 'Bay B · Rack 3', '').lastInsertRowid;
    addVar(itemSq, 'sq25', 'SQR-MS-25', '25×25mm · MS', { 'Section (mm)': '25×25', Grade: 'MS Bright' }, 140, 80, 74);
    addVar(itemSq, 'sq40', 'SQR-MS-40', '40×40mm · EN8', { 'Section (mm)': '40×40', Grade: 'EN8' }, 52, 70, 92);

    const itemAng = insertItem.run(catAngle, 'MS Structural Angle', 'STL-ANG', 'm', 'Bharat Steel Traders', 'Bay D · Outside', 'Used for power pack skids & frames').lastInsertRowid;
    addVar(itemAng, 'ang50', 'ANG-50x6', '50×50×6mm · MS', { 'Section (mm)': '50×50', Thickness: '6mm', Grade: 'IS 2062' }, 48, 25, 310);
    addVar(itemAng, 'ang65', 'ANG-65x6', '65×65×6mm · MS', { 'Section (mm)': '65×65', Thickness: '6mm', Grade: 'IS 2062' }, 18, 20, 415);

    const itemRect = insertItem.run(catRect, 'MS Rectangular Tube / Flat', 'STL-REC', 'm', 'Bharat Steel Traders', 'Bay D · Outside', '').lastInsertRowid;
    addVar(itemRect, 'rec100', 'REC-100x50x4', '100×50×4mm Tube', { 'Size (mm)': '100×50', Thickness: '4mm', Grade: 'MS ERW' }, 22, 15, 590);
    addVar(itemRect, 'rec75',  'REC-75x25-FL', '75×25mm Flat Bar', { 'Size (mm)': '75×25', Thickness: '25mm', Grade: 'MS' }, 14, 12, 680);

    const itemHex = insertItem.run(catHex, 'EN8 Hex Bar', 'STL-HEX', 'kg', 'Jindal Alloy Stockist', 'Bay B · Rack 4', '').lastInsertRowid;
    addVar(itemHex, 'hex24', 'HEX-EN8-24', '24mm A/F · EN8', { 'A/F Size (mm)': '24', Grade: 'EN8' }, 95, 50, 96);
    addVar(itemHex, 'hex36', 'HEX-EN8-36', '36mm A/F · EN8', { 'A/F Size (mm)': '36', Grade: 'EN8' }, 34, 45, 98);

    const itemPlate = insertItem.run(catPlates, 'MS / Boiler Plate', 'STL-PLT', 'kg', 'Maharashtra Steel Co.', 'Bay C · Plate Yard', '').lastInsertRowid;
    addVar(itemPlate, 'plt10', 'PLT-MS-10', '10mm Plate · IS 2062', { 'Thickness (mm)': '10', Grade: 'IS 2062', 'Sheet Size': '1250×2500mm' }, 320, 180, 72);
    addVar(itemPlate, 'plt16', 'PLT-MS-16', '16mm Plate · IS 2062', { 'Thickness (mm)': '16', Grade: 'IS 2062', 'Sheet Size': '1250×2500mm' }, 110, 160, 74);
    addVar(itemPlate, 'plt25', 'PLT-MS-25', '25mm Plate · Boiler',  { 'Thickness (mm)': '25', Grade: 'SA 516 Gr70', 'Sheet Size': '1250×2500mm' }, 210, 120, 88);

    // Cylinders -> Seals & Iron
    const itemSeal = insertItem.run(catSeals, 'Hydraulic Cylinder Seal Kit', 'CYL-SEL', 'sets', 'Freudenberg / Simrit Dist.', 'Store Room · Bin C1', '').lastInsertRowid;
    addVar(itemSeal, 's63',  'SEL-063x35', '63×35mm PU Kit',  { 'Bore × Rod (mm)': '63×35',  Material: 'PU + NBR', 'Pressure Rating': '250 bar' }, 18, 10, 510);
    addVar(itemSeal, 's80',  'SEL-080x45', '80×45mm PU Kit',  { 'Bore × Rod (mm)': '80×45',  Material: 'PU + PTFE', 'Pressure Rating': '315 bar' }, 3, 12, 690);
    addVar(itemSeal, 's100', 'SEL-100x56', '100×56mm PU Kit', { 'Bore × Rod (mm)': '100×56', Material: 'PU + PTFE', 'Pressure Rating': '315 bar' }, 7, 6, 940);

    const itemIron = insertItem.run(catIron, 'Cylinder Iron & Forged Sub-Parts', 'CYL-IRN', 'pcs', 'Deccan Forge Works', 'Bay C · Heavy Rack', '').lastInsertRowid;
    addVar(itemIron, 'i63c', 'IRN-CLV-63',  '63mm Forged Clevis Cap', { 'Bore Size (mm)': '63', Part: 'Clevis Cap', Material: 'Forged MS' }, 16, 10, 620);
    addVar(itemIron, 'i80c', 'IRN-CLV-80',  '80mm Forged Clevis Cap', { 'Bore Size (mm)': '80', Part: 'Clevis Cap', Material: 'Forged MS' }, 4, 10, 920);
    addVar(itemIron, 'i80g', 'IRN-GLD-80',  '80mm Gland Bush (CI)',   { 'Bore Size (mm)': '80', Part: 'Gland Bush', Material: 'SG Iron' }, 9, 8, 780);
    addVar(itemIron, 'i100p','IRN-PST-100', '100mm Piston Head (CI)', { 'Bore Size (mm)': '100', Part: 'Piston Head', Material: 'SG Iron' }, 6, 4, 1150);

    // Power Pack Components -> Pumps, Valves, Manifolds (01/03/04/06), Fittings
    const itemPump = insertItem.run(catPumps, 'Hydraulic Pump', 'PP-PMP', 'pcs', 'Yukens / Dowty Dist.', 'Store Room · Rack P1', '').lastInsertRowid;
    addVar(itemPump, 'pmp16', 'PMP-GR-16', '16 LPM Gear Pump',    { 'Flow (LPM)': '16', 'Pump Type': 'Gear', 'Mount / Shaft': 'SAE-A / Key' }, 6, 3, 4200);
    addVar(itemPump, 'pmp25', 'PMP-GR-25', '25 LPM Gear Pump',    { 'Flow (LPM)': '25', 'Pump Type': 'Gear', 'Mount / Shaft': 'SAE-A / Key' }, 2, 3, 5400);
    addVar(itemPump, 'pmp40', 'PMP-VN-40', '40 LPM Vane Pump',    { 'Flow (LPM)': '40', 'Pump Type': 'Vane', 'Mount / Shaft': 'SAE-B' }, 3, 2, 12800);
    addVar(itemPump, 'pmp63', 'PMP-AX-63', '63 LPM Piston Pump',  { 'Flow (LPM)': '63', 'Pump Type': 'Axial Piston', 'Mount / Shaft': 'SAE-B' }, 1, 1, 34500);

    const itemValve = insertItem.run(catValves, 'Hydraulic Control Valve', 'PP-VLV', 'pcs', 'Polyhydron / Yuken Dist.', 'Store Room · Rack V1', '').lastInsertRowid;
    addVar(itemValve, 'vlvDCV', 'VLV-DCV-03', 'DCV CETOP-03 · 24V Solenoid', { 'Valve Type': 'Directional (4/3)', Size: 'CETOP-03', Actuation: '24V DC Solenoid' }, 5, 4, 4800);
    addVar(itemValve, 'vlvRLF', 'VLV-RLF-34', 'Relief Valve 3/4" BSP',       { 'Valve Type': 'Pressure Relief', Size: '3/4" BSP', Actuation: 'Manual Knob' }, 2, 4, 3200);
    addVar(itemValve, 'vlvCHK', 'VLV-PCK-12', 'Pilot Check Valve 1/2"',      { 'Valve Type': 'Pilot Check', Size: '1/2" BSP', Actuation: 'Pilot' }, 8, 4, 2400);

    const itemMan = insertItem.run(catManifolds, 'Hydraulic Manifold Block (01/03/04/06)', 'PP-MAN', 'pcs', 'In-House CNC / Hindalco', 'Store Room · Rack M1', 'Sizes 01, 03, 04, and 06 ready for custom stations').lastInsertRowid;
    addVar(itemMan, 'man01', 'MAN-01-1ST', 'Size 01 · 1-Station Aluminum', { 'Manifold Size': '01', Stations: '1-Station', Material: 'Alu 6061' }, 6, 4, 1650);
    addVar(itemMan, 'man03', 'MAN-03-3ST', 'Size 03 · 3-Station Steel',    { 'Manifold Size': '03', Stations: '3-Station', Material: 'MS / EN8' }, 1, 4, 3900);
    addVar(itemMan, 'man04', 'MAN-04-2ST', 'Size 04 · 2-Station Steel',    { 'Manifold Size': '04', Stations: '2-Station', Material: 'MS / EN8' }, 3, 2, 5200);
    addVar(itemMan, 'man06', 'MAN-06-4ST', 'Size 06 · 4-Station Heavy',    { 'Manifold Size': '06', Stations: '4-Station', Material: 'SG Iron' }, 2, 2, 8900);

    const itemFit = insertItem.run(catFittings, 'Fittings & High-Pressure Hose', 'PP-FIT', 'pcs', 'Gates / Swagelok India', 'Store Room · Bin F2', '').lastInsertRowid;
    addVar(itemFit, 'fitBSP', 'FIT-BSP-12', '1/2" BSP Swivel Adaptor',   { 'Thread / Size': '1/2" BSP', Type: 'Adaptor', Pressure: '350 bar' }, 64, 30, 115);
    addVar(itemFit, 'fitHS1', 'FIT-HS-R2-12', 'SAE 100 R2 Hose 1/2" (m)', { 'Thread / Size': '1/2"', Type: 'Hydraulic Hose', Pressure: '275 bar' }, 42, 25, 265);
    addVar(itemFit, 'fitFLG', 'FIT-FLG-34', 'SAE Split Flange 3/4"',      { 'Thread / Size': '3/4" SAE', Type: 'Flange', Pressure: '420 bar' }, 9, 12, 430);

    // Miscellaneous
    const itemMisc = insertItem.run(catMisc, 'Shop Consumables & Accessories', 'MSC-GEN', 'pcs', 'Servo / Industrial Supply', 'Store Room · Bay E', '').lastInsertRowid;
    addVar(itemMisc, 'oil46', 'MSC-OIL-46',  'Hydraulic Oil ISO VG 46 (L)', { 'Spec / Size': 'ISO VG 46', Brand: 'Servo' }, 140, 120, 195);
    addVar(itemMisc, 'gauge', 'MSC-PG-400',  'Pressure Gauge 0–400 bar',    { 'Spec / Size': '63mm · 400 bar', Brand: 'WIKA' }, 3, 6, 860);
    addVar(itemMisc, 'filt',  'MSC-RLF-25',  'Return Line Filter 25μm',     { 'Spec / Size': '25 micron / 1"', Brand: 'Hydac' }, 5, 4, 1450);
    addVar(itemMisc, 'tie16', 'MSC-TR-M16',  'High-Tensile Tie Rod M16',    { 'Spec / Size': 'M16 × 1000mm', Brand: 'Unbrako' }, 44, 24, 340);

    // --- 3. Employees (Owner, Supervisor, Storekeeper + Operators) ---
    const empOwner = insertEmployee.run('Mr. Rajesh Deshmukh', 'Owner / Director', 'Owner', 'Day Shift').lastInsertRowid;
    const empSup   = insertEmployee.run('Suresh Yadav', 'Floor Supervisor', 'Supervisor', 'Day Shift').lastInsertRowid;
    const empStore = insertEmployee.run('Prakash Jadhav', 'Storekeeper', 'Storekeeper', 'Day Shift').lastInsertRowid;
    const emp1 = insertEmployee.run('Vikram Patil', 'CNC & M1TR Operator', 'Supervisor', 'Day Shift').lastInsertRowid;
    const emp2 = insertEmployee.run('Manoj Sharma', 'Sr. Lathe Operator', 'Supervisor', 'Day Shift').lastInsertRowid;
    const emp3 = insertEmployee.run('Anil Verma', 'Lathe & Turning', 'Supervisor', 'Day Shift').lastInsertRowid;
    const emp4 = insertEmployee.run('Kiran Kulkarni', 'Surface Grinder Op.', 'Supervisor', 'Day Shift').lastInsertRowid;
    const emp5 = insertEmployee.run('Santosh Gupta', 'MIG/TIG Fabricator', 'Supervisor', 'Day Shift').lastInsertRowid;
    const emp6 = insertEmployee.run('Deepak Nair', 'Powerpack Assembly Lead', 'Supervisor', 'Day Shift').lastInsertRowid;
    const emp7 = insertEmployee.run('Mahesh Pawar', 'Cylinder Assembly Lead', 'Supervisor', 'Day Shift').lastInsertRowid;
    const emp8 = insertEmployee.run('Ramesh Shinde', 'Lathe Operator (Shift B)', 'Supervisor', 'Evening Shift').lastInsertRowid;

    // --- 4. Work Orders (Upcoming, Delayed, Ready to Dispatch, Dispatched) ---
    const wo1 = insertOrder.run('PW-2026-201', 'Bharat Earthmovers', 'Cylinder', '80×45×600mm Tie-Rod Cylinder', 6, isoDateOffset(1), 'Urgent', 'Delayed', '', null, null, '').lastInsertRowid;
    const wo2 = insertOrder.run('PW-2026-202', 'Shree Steelworks', 'Powerpack', '10 HP · 200L Hydraulic Powerpack', 2, isoDateOffset(2), 'High', 'Delayed', '', null, null, '').lastInsertRowid;
    const wo3 = insertOrder.run('PW-2026-203', 'Apex Pressing Systems', 'Cylinder', '100×56×800mm Mill Cylinder', 3, isoDateOffset(3), 'High', 'In Progress', '', null, null, '').lastInsertRowid;
    const wo4 = insertOrder.run('PW-2026-204', 'Kisan Agro Equipments', 'Powerpack', '5 HP · 80L Compact Powerpack', 2, isoDateOffset(4), 'Normal', 'In Progress', '', null, null, '').lastInsertRowid;
    const wo5 = insertOrder.run('PW-2026-205', 'Nova Forge Pvt Ltd', 'Manifold', 'Manifold Size 03 · 3-Station Assembly', 4, isoDateOffset(5), 'High', 'In Progress', '', null, null, '').lastInsertRowid;
    // Ready to Dispatch queue (Powerpacks & Cylinders)
    insertOrder.run('PW-2026-198', 'Deccan Concrete Pumps', 'Powerpack', '15 HP · 420L Twin-Pump Powerpack', 1, isoDateOffset(0), 'High', 'Ready to Dispatch', 'Passed 210 bar pressure & temperature run-test (4 hrs). Paint cured.', new Date().toISOString(), null, '');
    insertOrder.run('PW-2026-199', 'Omkar Machine Tools', 'Cylinder', '63×35×500mm Double-Acting Cylinder', 4, isoDateOffset(0), 'Normal', 'Ready to Dispatch', 'Zero seepage at 250 bar static hold. Port plugs fitted.', new Date().toISOString(), null, '');
    insertOrder.run('PW-2026-200', 'Mehta Crane Builders', 'Cylinder', '80×45×450mm Stabilizer Cylinder', 2, isoDateOffset(1), 'High', 'Ready to Dispatch', 'QC sticker applied, chrome rods wrapped for transit.', new Date().toISOString(), null, '');
    // Past dispatched
    insertOrder.run('PW-2026-195', 'Sahyadri Mining Co.', 'Powerpack', '7.5 HP · 200L Powerpack Unit', 1, isoDateOffset(-3), 'Normal', 'Dispatched', 'Delivered with test certificate', isoDateOffset(-4), isoDateOffset(-3), 'DC-8842');
    insertOrder.run('PW-2026-196', 'Western Auto Press', 'Cylinder', '63×35×400mm Clamping Cylinders', 6, isoDateOffset(-2), 'Normal', 'Dispatched', 'All 6 units dispatched', isoDateOffset(-3), isoDateOffset(-2), 'DC-8849');

    // Upcoming assembly requirements (triggers Reorder Alerts automatically!)
    insertReq.run(wo1, variantIds.p80, 10);
    insertReq.run(wo1, variantIds.r45, 8);
    insertReq.run(wo1, variantIds.s80, 6);
    insertReq.run(wo1, variantIds.i80c, 6);
    insertReq.run(wo2, variantIds.m10, 2);
    insertReq.run(wo2, variantIds.t200, 2);
    insertReq.run(wo2, variantIds.pmp25, 2);
    insertReq.run(wo2, variantIds.vlvRLF, 2);
    insertReq.run(wo2, variantIds.gauge, 4);
    insertReq.run(wo4, variantIds.m5, 2);
    insertReq.run(wo5, variantIds.man03, 4);

    // --- 5. All 14 Exact Panwell Machines & Stations ---
    const machinesSeed = [
      ['M1TR 1', 'M1TR 1', 'M1TR', wo5, emp1, 'Milling Manifold Size 03 port faces', 65, 'Running', '', '', isoDateOffset(2)],
      ['M1TR 2', 'M1TR 2', 'M1TR', wo3, emp1, 'Slotting clevis mounting brackets', 40, 'Running', '', '', isoDateOffset(3)],
      ['CNC 1',  'CNC 1',  'CNC',  wo1, emp1, 'Finish turning 80mm piston & gland', 55, 'Delayed', 'Material Shortage', 'Waiting for 4m more Ø45 chrome rod (ROD-CR-045) from Precision Chrome.', isoDateOffset(1)],
      ['CNC 2',  'CNC 2',  'CNC',  wo3, emp2, 'Bore chamfer & groove on 100mm heads', 78, 'Running', '', '', isoDateOffset(2)],
      ['LATHE 1', 'LATHE 1', 'LATHE', wo1, emp2, 'Threading rod ends M36×2 (6 pcs)', 85, 'Running', '', '', isoDateOffset(1)],
      ['LATHE 2', 'LATHE 2', 'LATHE', wo3, emp3, 'Rough turning 100mm piston heads', 50, 'Running', '', '', isoDateOffset(3)],
      ['LATHE 3', 'LATHE 3', 'LATHE', null, null, '', 0, 'Idle', '', '', null],
      ['LATHE 4', 'LATHE 4', 'LATHE', wo2, emp3, 'Machining bell-housing coupling flange', 30, 'Delayed', 'Machine Breakdown', 'Tailstock bearing noise reported — maintenance checking alignment.', isoDateOffset(2)],
      ['LATHE 5', 'LATHE 5', 'LATHE', wo4, emp8, 'Turning filler neck & suction collars', 70, 'Running', '', '', isoDateOffset(3)],
      ['LATHE 6', 'LATHE 6', 'LATHE', null, emp8, 'Scheduled chuck jaw calibration', 0, 'Maintenance', 'Machine Breakdown', 'Preventive jaw truing & coolant pump flush today.', isoDateOffset(1)],
      ['SURFACE GRINDER', 'SURFACE GRINDER', 'GRINDING', wo5, emp4, 'Grinding manifold sealing face Ra 0.4', 60, 'Running', '', '', isoDateOffset(2)],
      ['FABRICATION', 'FABRICATION', 'FABRICATION', wo2, emp5, 'Welding 200L oil tank baffle & seam', 45, 'Delayed', 'Material Shortage', '10 HP Foot Flange motor pending; tank #2 plate seam paused.', isoDateOffset(2)],
      ['ASSEMBLY-PP', 'Powerpack Assembly', 'ASSEMBLY ONGOING', wo4, emp6, 'Piping 5 HP compact powerpack & DCV-03', 72, 'Running', '', '', isoDateOffset(2)],
      ['ASSEMBLY-CYL', 'Cylinders Assembly', 'ASSEMBLY ONGOING', wo1, emp7, 'Assembling 80×45mm cylinders (2/6 done)', 35, 'Delayed', 'Material Shortage', 'Short 3 pcs PU seal kit 80×45mm (SEL-080x45). Supplier ETA tomorrow.', isoDateOffset(1)]
    ];

    const mIds = {};
    for (const row of machinesSeed) {
      const mId = insertMachine.run(...row).lastInsertRowid;
      mIds[row[0]] = mId;
    }

    // Sample machine-by-machine plan for active orders: [machine, estimated hours, % done]
    const insertStep = db.prepare('INSERT INTO order_steps (order_id, seq, machine_id, est_hours, done_pct) VALUES (?, ?, ?, ?, ?)');
    [
      [wo1, [['LATHE 1', 6, 85], ['CNC 1', 8, 55], ['ASSEMBLY-CYL', 10, 35]]],
      [wo2, [['LATHE 4', 6, 30], ['FABRICATION', 12, 45], ['ASSEMBLY-PP', 8, 0]]],
      [wo3, [['LATHE 2', 6, 50], ['CNC 2', 8, 78], ['M1TR 2', 4, 40], ['ASSEMBLY-CYL', 6, 0]]],
      [wo4, [['LATHE 5', 4, 70], ['ASSEMBLY-PP', 8, 72]]],
      [wo5, [['M1TR 1', 8, 65], ['SURFACE GRINDER', 4, 60]]]
    ].forEach(([orderId, steps]) => steps.forEach(([code, hours, pct], i) => insertStep.run(orderId, i + 1, mIds[code], hours, pct)));

    // --- 6. Initial Stock Movements ---
    insertMovement.run(variantIds.p80, 'OUT', 6, 'PW-2026-201', 'Issued barrels for Bharat Earthmovers', 'Storekeeper', 'Prakash Jadhav', '-1 day');
    insertMovement.run(variantIds.s80, 'OUT', 2, 'PW-2026-201', 'Issued to Cylinder Assembly', 'Storekeeper', 'Prakash Jadhav', '-18 hours');
    insertMovement.run(variantIds.m3, 'IN', 4, 'GRN-419', 'Received from Bharat Bijlee dealer', 'Storekeeper', 'Prakash Jadhav', '-2 days');
    insertMovement.run(variantIds.t200, 'IN', 1, 'GRN-420', 'Completed by in-house fabrication', 'Storekeeper', 'Prakash Jadhav', '-6 hours');
    insertMovement.run(variantIds.oil46, 'OUT', 60, 'PW-2026-198', 'Oil fill for 15HP twin-pump powerpack', 'Storekeeper', 'Prakash Jadhav', '-3 hours');
    insertMovement.run(variantIds.man03, 'OUT', 2, 'PW-2026-205', 'Issued to M1TR 1 for port face milling', 'Storekeeper', 'Prakash Jadhav', '-5 hours');

    // --- 7. Initial Progress Logs ---
    insertLog.run(mIds['CNC 1'], wo1, 'Vikram Patil', 55, 'Delayed', 'Material Shortage', 'Held remaining 4 rods awaiting Ø45 chrome stock.', 'Suresh Yadav', '-2 hours');
    insertLog.run(mIds['ASSEMBLY-CYL'], wo1, 'Mahesh Pawar', 35, 'Delayed', 'Material Shortage', '2 cylinders assembled & tested; 4 waiting for SEL-080x45.', 'Suresh Yadav', '-90 minutes');
    insertLog.run(mIds['LATHE 4'], wo2, 'Anil Verma', 30, 'Delayed', 'Machine Breakdown', 'Stopped on bearing vibration, alerted maintenance.', 'Suresh Yadav', '-3 hours');
    insertLog.run(mIds['ASSEMBLY-PP'], wo4, 'Deepak Nair', 72, 'Running', '', 'Motor & gear pump mounted; pressure gauge wiring next.', 'Suresh Yadav', '-45 minutes');
    insertLog.run(mIds['M1TR 1'], wo5, 'Vikram Patil', 65, 'Running', '', '2 of 4 manifold blocks milled to spec.', 'Suresh Yadav', '-4 hours');

    ensureMiscSubcategories(db);
    db.exec('COMMIT');
    return true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  const did = ensureSeeded({ force });
  console.log(did ? 'Seeded Panwell Hydraulics database.' : 'Database already seeded.');
}

module.exports = { ensureSeeded };
