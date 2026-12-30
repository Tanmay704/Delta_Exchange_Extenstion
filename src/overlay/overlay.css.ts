export const OVERLAY_CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.wrap { position: fixed; z-index: 2147483000; width: 540px; color: #1b2330; background: #fff; border: 1px solid #2b3445; border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.45); overflow: hidden; font-size: 12px; user-select: none; }
.wrap.live { border-color: #d6342c; box-shadow: 0 0 0 2px rgba(214,52,44,.55), 0 10px 30px rgba(0,0,0,.45); }
.bar { display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: #0f141b; color: #cfd6e3; cursor: move; }
.bar .title { font-weight: 600; letter-spacing: .3px; }
.badge { padding: 1px 7px; border-radius: 9px; font-size: 10px; font-weight: 700; }
.badge.demo { background: #2a6df4; color: #fff; }
.badge.live { background: #d6342c; color: #fff; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #c0392b; display: inline-block; }
.dot.ok { background: #27ae60; }
.sp { flex: 1; }
.ibtn { cursor: pointer; background: transparent; border: 0; color: #cfd6e3; font-size: 14px; padding: 2px 6px; border-radius: 4px; }
.ibtn:hover { background: #222b3a; }
.top { padding: 10px 14px 6px; background: #fff; }
.pair { display: flex; align-items: baseline; gap: 12px; }
.pair .sym { font-size: 15px; font-weight: 700; color: #1b2330; }
.pair .ltp { font-size: 22px; font-weight: 700; color: #1a73e8; font-variant-numeric: tabular-nums; }
.pair .ba { color: #8a93a3; font-size: 11px; font-variant-numeric: tabular-nums; }
.actions { display: flex; gap: 8px; margin-top: 8px; align-items: center; }
.btn { cursor: pointer; border: 0; border-radius: 6px; padding: 9px 0; font-weight: 700; font-size: 14px; color: #fff; flex: 1; }
.btn.buy { background: #1e9e5a; } .btn.buy:active, .btn.buy.sent { background: #14764a; }
.btn.sell { background: #d6453d; } .btn.sell:active, .btn.sell.sent { background: #a8322c; }
.btn small { font-weight: 500; opacity: .85; margin-left: 4px; }
.tool { cursor: pointer; width: 34px; height: 34px; border-radius: 50%; border: 1px solid #d5dbe5; background: #f4f6fa; font-size: 15px; color: #3b4658; }
.tool:hover { background: #e7ebf3; }
.tool.on { background: #1e9e5a; color: #fff; border-color: #1e9e5a; }
.tool.danger { background: #fdecea; color: #b3261e; border-color: #f2b8b5; }
.arm { cursor: pointer; padding: 0 12px; height: 34px; border-radius: 17px; border: 1px solid #c8d0de; background: #eef1f6; font-weight: 700; font-size: 11px; color: #5a6578; }
.arm.on { background: #1e9e5a; border-color: #1e9e5a; color: #fff; }
.stats { display: flex; justify-content: space-around; padding: 8px 6px; background: #f6f7fa; border-top: 1px solid #e3e7ee; border-bottom: 1px solid #e3e7ee; text-align: center; }
.stats .lbl { color: #8a93a3; font-size: 10px; text-transform: uppercase; letter-spacing: .4px; cursor: pointer; }
.stats .val { font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; }
.pos { color: #1e9e5a; } .neg { color: #d6453d; } .mut { color: #8a93a3; }
.tbl { background: #10151d; color: #d7deeb; min-height: 52px; max-height: 260px; overflow: auto; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th { text-align: left; padding: 5px 7px; color: #8a93a3; font-weight: 600; font-size: 10px; background: #0b0f15; position: sticky; top: 0; }
td { padding: 5px 7px; border-top: 1px solid #1f2733; white-space: nowrap; }
td.side-b { color: #3ddc84; font-weight: 700; } td.side-s { color: #ff6b63; font-weight: 700; }
.step { display: inline-flex; flex-direction: column; vertical-align: middle; margin-left: 3px; }
.step span { cursor: pointer; font-size: 10px; line-height: 10px; width: 14px; height: 12px; text-align: center; border: 1px solid #3a475c; border-radius: 3px; color: #9db0cc; }
.step span:hover { background: #26324a; }
.x { cursor: pointer; color: #8a93a3; font-size: 14px; } .x:hover { color: #ff6b63; }
.st { font-size: 10px; padding: 1px 5px; border-radius: 4px; background: #2a3344; color: #cdd6e6; }
.st.bad { background: #8d1f19; color: #fff; }
.empty { padding: 16px; text-align: center; color: #6b768a; }
.alerts { background: #10151d; }
.alert { display: flex; gap: 8px; padding: 6px 10px; font-size: 11px; align-items: center; border-top: 1px solid #1f2733; }
.alert.info { color: #9ec3ff; } .alert.warn { color: #ffd479; } .alert.critical { color: #fff; background: #8d1f19; font-weight: 600; }
.alert .t { flex: 1; user-select: text; }
.alert button { cursor: pointer; border: 1px solid #ffffff55; background: transparent; color: inherit; border-radius: 4px; font-size: 10px; padding: 1px 6px; }
.foot { display: flex; gap: 10px; padding: 5px 10px; background: #0b0f15; color: #8a93a3; font-size: 10px; flex-wrap: wrap; }
.foot b { color: #cfd6e3; font-weight: 600; }
.cfg { position: absolute; inset: 0; background: rgba(8,11,16,.72); display: flex; align-items: center; justify-content: center; }
.cfgbox { width: 500px; max-height: 92%; overflow: auto; background: #fff; border-radius: 10px; padding: 14px 16px; }
.cfgbox h3 { margin: 0 0 8px; text-align: center; color: #1f4f8a; letter-spacing: 1px; font-size: 13px; }
.grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px 14px; }
.fld label { display: block; font-size: 10px; font-weight: 700; color: #3a4a78; margin-bottom: 2px; }
.fld .in { display: flex; align-items: center; gap: 4px; }
.fld input[type=number] { width: 100%; padding: 4px 6px; border: 1px solid #c8d0de; border-radius: 5px; font-size: 13px; text-align: center; }
.fld .pm { cursor: pointer; width: 20px; height: 20px; line-height: 18px; text-align: center; border: 1px solid #c8d0de; border-radius: 50%; color: #3a4a78; }
.row2 { display: flex; gap: 10px; margin-top: 10px; align-items: center; }
.row2 select, .row2 input[type=text] { padding: 4px 6px; border: 1px solid #c8d0de; border-radius: 5px; }
.save { cursor: pointer; margin-left: auto; padding: 7px 18px; border: 0; border-radius: 6px; background: #1a73e8; color: #fff; font-weight: 700; }
.cancel { cursor: pointer; padding: 7px 14px; border: 1px solid #c8d0de; border-radius: 6px; background: #fff; }
.note { font-size: 10px; color: #8a93a3; margin-top: 8px; }
.err { color: #b3261e; font-size: 11px; margin-top: 6px; }
.stale { padding: 8px 10px; background: #8d1f19; color: #fff; font-weight: 600; }
.collapsed .top, .collapsed .stats, .collapsed .tbl, .collapsed .alerts, .collapsed .foot { display: none; }
`;
