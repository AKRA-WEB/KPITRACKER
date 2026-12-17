/**
 * KPI Kanban Board
 * Multi-status task management with incoming issue intake lane,
 * checklists, comments, activity log, drag & drop, and 5S history link.
 */
(function(window) {
    'use strict';

    const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    function esc(val) {
        return String(val ?? '').replace(/[&<>"']/g, c => ESC_MAP[c] || c);
    }

    const STATUSES = [
        { id: 'open', label: 'รอเริ่ม', dotClass: 'bg-slate-400', badgeClass: 'bg-slate-100 text-slate-700' },
        { id: 'progress', label: 'กำลังทำ', dotClass: 'bg-blue-500', badgeClass: 'bg-blue-50 text-blue-700' },
        { id: 'blocked', label: 'ติดขัด / รอ', dotClass: 'bg-amber-500', badgeClass: 'bg-amber-50 text-amber-800' },
        { id: 'done', label: 'เสร็จแล้ว', dotClass: 'bg-emerald-500', badgeClass: 'bg-emerald-50 text-emerald-800' }
    ];

    function jsArg(value) { return esc(JSON.stringify(String(value))); }

    // State container
    const state = {
        tasks: [],
        incomingIssues: [],
        view: 'board', // 'board' | 'list' | 'mine' | 'archive'
        mobileLane: 'open', // 'issue' | 'open' | 'progress' | 'blocked' | 'done'
        search: '',
        ownerFilter: '',
        categoryFilter: '',
        overdueOnly: false,
        blockedOnly: false,
        month: 'current',
        carryover: true,
        monthViewerUid: null,
        activeTaskId: null,
        draggedTaskId: null,
        isInitialized: false,
        deletionRequests: {},
        cacheAt: 0,
        cacheKey: '',
        loadError: false
    };

    function context() { return window.getKpiTaskContext?.() || {token:null,branch:'',userUid:'',name:'',employees:[],can:()=>false}; }
    const MONTH_NAMES = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
    const monthFormatter = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit'});

    // Only canonical dates count. Never infer a month from due dates, codes or edits.
    function timestampMonth(value) {
        if (typeof value !== 'string') return '';
        const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2}))?$/);
        if (!match) return '';
        const [,year,month,day,hour,minute,second] = match;
        const calendar = new Date(0);
        calendar.setUTCFullYear(Number(year), Number(month)-1, Number(day));
        if (Number(year)<1 || calendar.getUTCFullYear()!==Number(year) || calendar.getUTCMonth()+1!==Number(month) || calendar.getUTCDate()!==Number(day)) return '';
        if (hour && (Number(hour)>23 || Number(minute)>59 || Number(second)>59)) return '';
        // A date-only value is explicitly a Bangkok calendar date, never browser-local.
        const date = new Date(match[4] ? value.trim() : value.trim()+'T00:00:00+07:00');
        if (!Number.isFinite(date.getTime())) return '';
        const parts = monthFormatter.formatToParts(date);
        return parts.find(p=>p.type==='year').value.padStart(4,'0')+'-'+parts.find(p=>p.type==='month').value;
    }
    function currentMonth() { return timestampMonth(new Date(Date.now()).toISOString()); }
    function selectedMonth() { return state.month==='current' ? currentMonth() : state.month; }
    function monthLabel(month) { return MONTH_NAMES[Number(month.slice(5))-1]+' '+(Number(month.slice(0,4))+543); }
    function syncMonthIdentity() {
        const uid = String(context().userUid||'').trim().toLowerCase();
        if (state.monthViewerUid!==null && state.monthViewerUid!==uid) {
            state.month='current'; state.carryover=true;
            state.tasks=[]; state.incomingIssues=[]; state.employees=[];
            state.loadTicket=(state.loadTicket||0)+1;
        }
        state.monthViewerUid=uid;
    }
    function matchesMonth(task) {
        if (state.month==='all') return true;
        if (state.month==='unknown') return task.status==='done'&&!task.resolutionMonth;
        const month=selectedMonth();
        if (task.status==='done') return task.resolutionMonth===month;
        return !task.createdMonth || task.createdMonth===month || (state.carryover&&task.createdMonth<month);
    }
    function isCarryover(task) {
        return !['all','unknown'].includes(state.month) && task.status!=='done' && !!task.createdMonth && task.createdMonth<selectedMonth();
    }
    function renderMonthBadge(task) {
        let label='';
        if(task.status==='done'&&!task.resolutionMonth) label='ไม่ทราบเดือนที่ปิด';
        else if(task.status!=='done'&&!task.createdMonth) label='ไม่ระบุวันที่สร้าง';
        else if(isCarryover(task)) label='ค้างจาก '+monthLabel(task.createdMonth);
        return label ? `<div class="kb-month-badge">${esc(label)}</div>` : '';
    }
    function setMonth(value) {
        if(!['current','all','unknown'].includes(value)&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return;
        syncMonthIdentity(); state.month=value; renderBoard();
    }
    function setCarryover(value) { syncMonthIdentity(); state.carryover=!!value; renderBoard(); }
    function renderMonthControls(unknownCount) {
        const select=document.getElementById('kb-month-filter');
        if(select) {
            const months=state.tasks.flatMap(t=>[t.createdMonth,t.resolutionMonth]).filter(Boolean);
            const current=currentMonth();
            const earliest=months.reduce((a,b)=>b<a?b:a,current);
            const latest=months.reduce((a,b)=>b>a?b:a,current);
            const index=m=>Number(m.slice(0,4))*12+Number(m.slice(5))-1;
            let options=`<option value="current">เดือนนี้ · ${esc(monthLabel(current))}</option><option value="all">ทั้งหมด</option>`;
            for(let n=index(latest);n>=index(earliest);n--) {
                const month=String(Math.floor(n/12)).padStart(4,'0')+'-'+String(n%12+1).padStart(2,'0');
                options+=`<option value="${month}">${esc(monthLabel(month))}</option>`;
            }
            if(unknownCount||state.month==='unknown') options+='<option value="unknown">ไม่ทราบเดือนที่ปิด</option>';
            if(!['current','all','unknown'].includes(state.month)&&!options.includes(`value="${state.month}"`)) options+=`<option value="${esc(state.month)}">${esc(monthLabel(state.month))}</option>`;
            if(select.innerHTML!==options) select.innerHTML=options;
            select.value=state.month;
        }
        const checkbox=document.getElementById('kb-carryover');
        if(checkbox) { checkbox.checked=state.carryover; checkbox.disabled=['all','unknown'].includes(state.month); }
        const unknown=document.getElementById('kb-unknown-closed');
        if(unknown) {
            unknown.textContent=`ไม่ทราบเดือนที่ปิด (${unknownCount})`;
            unknown.classList.toggle('hidden',!unknownCount);
        }
        const help=document.getElementById('kb-month-summary');
        if(help) help.textContent=state.month==='unknown' ? 'งานเสร็จที่ไม่มีวันที่ปิด · ยังไม่จัดเข้าเดือนใด' : state.month==='all' ? 'ทุกเดือน · แสดงตามสถานะปัจจุบัน' : `${monthLabel(selectedMonth())}${state.carryover?' + งานค้างจากเดือนก่อน':''} · งานเสร็จอิงเดือนที่ปิด`;
        if(select)select.disabled=state.view==='archive';
        if(checkbox&&state.view==='archive')checkbox.disabled=true;
        if(unknown&&state.view==='archive')unknown.classList.add('hidden');
        if(help&&state.view==='archive')help.textContent='แสดงงานที่เก็บไว้ทุกเดือน · เนื้อหาเดิมยังอยู่ · คืนงานเพื่อแก้ไข';
    }
    function branches(){const c=context();const privileged=(c.roles||[]).some(role=>['ADMIN','SUPERVISOR'].includes(String(role).trim().toUpperCase()));return [...new Set((privileged?(c.allowedBranches||[c.branch]):[c.branch]).filter(b=>['AKRA','TRD'].includes(b)))];}
    function scope(){return branches().includes(state.branchScope)||state.branchScope==='ALL'&&branches().length>1?state.branchScope:context().branch;}
    function scopedBranches(){return scope()==='ALL'?branches():[scope()];}
    function syncTaskContext() {
        const c=context(),key=JSON.stringify([c.token,c.branch,String(c.userUid||'').toLowerCase(),scope()]);
        if(state.taskContextKey!==undefined&&state.taskContextKey!==key) {
            state.tasks=[];state.incomingIssues=[];state.employees=[];state.deletionRequests={};state.imageRetries={};
            state.cacheAt=0;state.cacheKey='';state.loadError=false;
            state.lifecycleTicket=(state.lifecycleTicket||0)+1;state.loadTicket=(state.loadTicket||0)+1;
            state.saving=false;closeDrawer();
        }
        state.taskContextKey=key;
        if(state.view==='archive'&&!c.can('manageTeamTasks'))state.view='board';
    }
    function taskContextCurrent(c,selected,ticket) { const current=context();return c.token===current.token&&c.branch===current.branch&&c.userUid===current.userUid&&selected===scope()&&ticket===state.lifecycleTicket; }
    function deletionPending(task) { return task.deletionPending || !!state.deletionRequests[task.id]; }
    function canManageTask(task) { return !!context().token&&context().can('manageTeamTasks')&&scopedBranches().includes(task.branch); }
    function renderBranchScope(){const el=document.getElementById('kb-branch-scope');if(el){el.innerHTML=branches().map(b=>`<option value="${b}">${b}</option>`).join('')+(branches().length>1?'<option value="ALL">ทั้งสองสาขา</option>':'');el.value=scope();}}
    async function setBranchScope(value){if(state.saving)return;if(value!=='ALL'&&!branches().includes(value)||value==='ALL'&&branches().length<2)return;state.branchScope=value;closeDrawer();await loadKanbanBoard();}
    function findTask(id){return state.tasks.find(t=>t.id===id)||(state.tasks.filter(t=>t.actionId===id).length===1?state.tasks.find(t=>t.actionId===id):null);}
    function canEdit(task) { const c=context(); return !task.isArchived&&!deletionPending(task)&&(c.can('manageTeamTasks') || (c.can('updateOwnTasks') && String(task.owner).toLowerCase()===String(c.userUid).toLowerCase())); }
    function taskPayload(t) { return {id:t.dbId,actionId:t.actionId||t.id,taskCode:t.taskCode,branch:t.branch||context().branch,isArchived:!!t.isArchived,title:t.title,detail:t.detail,ownerUid:t.owner,owner:t.ownerName,category:t.category,area:t.area,priority:t.priority==='high'?'High':'Medium',status:t.rawStatus==='Cancelled'?'Cancelled':{open:'Open',progress:'In Progress',blocked:'Blocked',done:'Resolved'}[t.status],dueDate:t.noDeadline && !t.due ? null : t.due,nextStep:t.next,blockedReason:t.blocked,resolutionNote:t.note,checklist:t.checklist,comments:t.comments,revision:t.revision}; }
    async function persistTask(candidate) {
        syncTaskContext();if (state.saving) return null;
        const c=context(),selected=scope(),ticket=state.lifecycleTicket;
        if (!c.token || !canEdit(candidate)) { notify('ไม่มีสิทธิ์แก้ไขงานนี้'); return null; }
        state.saving=true;
        try {
            const res=await window.AkraSupabaseKPI.saveKanbanTask(c.token,taskPayload(candidate),candidate.revision??0);
            if (!res?.task) throw Error('invalid_response');
            if (!taskContextCurrent(c,selected,ticket)) return null;
            const task=normalizeTask({...res.task,branch:candidate.branch||c.branch}); const i=state.tasks.findIndex(t=>t.id===task.id);
            if(i<0) state.tasks.unshift(task); else state.tasks[i]=task;
            state.cacheAt=0;
            renderBoard(); window.onKpiTaskChanged?.(task); return task;
        } catch(err) { if(taskContextCurrent(c,selected,ticket)){notify('บันทึกไม่สำเร็จ กรุณารีเฟรชข้อมูลก่อนลองอีกครั้ง'); await loadKanbanBoard();} return null; }
        finally {if(taskContextCurrent(c,selected,ticket))state.saving=false;}
    }

    function lifecycleIdentity(task) { return {branch:task.branch,actionId:task.actionId,taskId:task.dbId,taskCode:task.taskCode,expectedRevision:task.revision}; }
    function validLifecycleIdentity(task) { return !!task.dbId&&!!task.actionId&&!!task.taskCode&&Number.isSafeInteger(task.revision)&&task.revision>=1; }
    function matchingDeletion(result,request) { return result?.status==='success'&&(!result.branch||result.branch===request.branch)&&result.taskId===request.taskId&&result.actionId===request.actionId&&result.taskCode===request.taskCode&&result.requestId===request.requestId; }
    function resumeDeletion(task) {
        if(!state.deletionRequests[task.id]&&task.deletionPending&&task.deletionRequestId&&Number.isSafeInteger(task.deletionExpectedRevision)) {
            state.deletionRequests[task.id]={payload:{...lifecycleIdentity(task),expectedRevision:task.deletionExpectedRevision,requestId:task.deletionRequestId},state:'pending'};
        }
        return state.deletionRequests[task.id];
    }
    function renderLifecycleControls(task) {
        if(!canManageTask(task))return '';
        if(deletionPending(task))return '<section class="mb-5 p-3 rounded-xl border border-amber-200 bg-amber-50 text-xs"><p class="mb-2">กำลังรอยืนยันการลบงาน · ยังแก้ไขหรือคืนงานไม่ได้</p><button type="button" onclick="window.KpiKanbanBoard.openDeleteTask()" class="px-3 py-2 rounded-lg border border-amber-300 font-bold">ตรวจสอบการลบงาน</button></section>';
        return `<section class="mb-5 pt-3 border-t border-slate-200 text-xs"><p class="mb-2 text-slate-600">${task.isArchived?'งานนี้ถูกเก็บไว้ เนื้อหาและประวัติยังอยู่':'เก็บงานเพื่อซ่อนจากบอร์ดและคืนงานได้ภายหลัง'}</p><div class="flex flex-wrap gap-2"><button type="button" ${state.saving?'disabled':''} onclick="window.KpiKanbanBoard.setTaskArchived(${!task.isArchived})" class="px-3 py-2 rounded-lg border border-slate-300 font-bold">${task.isArchived?'คืนงานเข้าบอร์ด':'เก็บงาน'}</button><button type="button" ${state.saving?'disabled':''} onclick="window.KpiKanbanBoard.openDeleteTask()" class="px-3 py-2 rounded-lg border border-red-200 text-red-700 font-bold">ลบงานถาวร</button></div></section>`;
    }
    async function setTaskArchived(archived) {
        syncTaskContext();const task=findTask(state.activeTaskId);
        if(state.saving||!task||!canManageTask(task)||deletionPending(task)||!validLifecycleIdentity(task)||typeof archived!=='boolean')return;
        if(!window.confirm(archived?'เก็บงาน '+task.taskCode+'? เนื้อหาและประวัติยังอยู่ และคืนงานได้':'คืนงาน '+task.taskCode+' เข้าบอร์ด?'))return;
        const c=context(),selected=scope(),ticket=state.lifecycleTicket;state.saving=true;
        try {
            const result=await window.AkraSupabaseKPI.setKanbanTaskArchived(c.token,{...lifecycleIdentity(task),archived});
            if(!taskContextCurrent(c,selected,ticket))return;
            const next=normalizeTask(result.task||{});
            if(result.status!=='success'||next.dbId!==task.dbId||next.actionId!==task.actionId||next.branch!==task.branch||next.taskCode!==task.taskCode||next.isArchived!==archived)throw Error('invalid_response');
            state.tasks=state.tasks.map(row=>row.id===task.id?next:row);state.cacheAt=0;closeDrawer();renderBoard();window.onKpiTaskChanged?.(next);
            notify(archived?'เก็บงานแล้ว ดูและคืนงานได้ที่ “งานที่เก็บไว้”':'คืนงานแล้ว');
        }catch(error) {
            if(taskContextCurrent(c,selected,ticket)){notify('ยังยืนยันการเก็บหรือคืนงานไม่ได้ กรุณาตรวจสอบข้อมูลล่าสุด');await loadKanbanBoard();}
        }finally{if(taskContextCurrent(c,selected,ticket))state.saving=false;}
    }
    function openDeleteTask() {
        syncTaskContext();const task=findTask(state.activeTaskId);
        if(state.saving||!task||!canManageTask(task)||!validLifecycleIdentity(task))return;
        const receipt=resumeDeletion(task);
        if(task.deletionPending&&!receipt){notify('ยังตรวจสอบคำขอลบงานไม่ได้ กรุณาโหลดข้อมูลล่าสุด');return;}
        const messages={pending:'ยังลบไม่ครบ กดตรวจสอบผลก่อนลองคำขอเดิมอีกครั้ง',not_started:'ยังไม่ได้เริ่มลบงาน ลองคำขอเดิมอีกครั้งได้',unknown:'ยังยืนยันผลการลบไม่ได้ กดตรวจสอบผลก่อนลองอีกครั้ง'};
        showDrawer(`<div class="flex items-center justify-between mb-4"><h2 class="font-bold text-base">ลบงานถาวร</h2><button type="button" aria-label="ปิด" onclick="window.KpiKanbanBoard.closeDrawer()" class="px-3 py-2">ปิด</button></div><p class="text-sm font-bold mb-2">${esc(task.taskCode)} · ${esc(task.title)} · ${esc(task.branch)}</p><p class="text-xs text-red-700 mb-4">งาน Checklist ความคิดเห็น ประวัติ และรูปภาพทั้งหมดจะถูกลบ กู้คืนไม่ได้</p>${receipt?`<p role="status" class="text-xs text-amber-800 mb-3">${messages[receipt.state]||messages.unknown}</p><button type="button" onclick="window.KpiKanbanBoard.reconcileTaskDeletion()" class="mb-3 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold">ตรวจสอบผลการลบ</button>`:''}<form id="kb-delete-task-form" onsubmit="window.KpiKanbanBoard.handleDeleteTask(event)" class="space-y-3"><label for="kb-delete-task-code" class="block text-xs font-bold">พิมพ์รหัสงาน ${esc(task.taskCode)} เพื่อยืนยัน</label><input id="kb-delete-task-code" name="taskCode" type="text" required autocomplete="off" spellcheck="false" class="w-full p-2 rounded-lg border border-slate-300 text-sm"><button type="submit" class="px-4 py-2 rounded-lg bg-red-700 text-white font-bold text-xs">${receipt?'ลองลบด้วยคำขอเดิมอีกครั้ง':'ยืนยันลบงานถาวร'}</button></form>`);
        document.getElementById('kb-delete-task-code')?.focus();
    }
    function completeTaskDeletion(task,receipt) {
        state.tasks=state.tasks.filter(row=>row.id!==task.id);delete state.deletionRequests[task.id];state.cacheAt=0;
        closeDrawer();renderBoard();window.onKpiTaskChanged?.({...task,deleted:true,requestId:receipt.payload.requestId});notify('ลบงานและข้อมูลทั้งหมดแล้ว');
    }
    async function readTaskDeletion(task,receipt,c,selected,ticket) {
        const result=await window.AkraSupabaseKPI.getKanbanTaskDeletion(c.token,receipt.payload);
        if(!taskContextCurrent(c,selected,ticket))return null;
        if(!matchingDeletion(result,receipt.payload)||!['not_started','pending','completed'].includes(result.state))throw Error('invalid_receipt');
        receipt.state=result.state;
        if(result.state==='completed')completeTaskDeletion(task,receipt);
        return result.state;
    }
    async function reconcileTaskDeletion() {
        syncTaskContext();const task=findTask(state.activeTaskId),receipt=task&&resumeDeletion(task);
        if(state.saving||!task||!receipt||!canManageTask(task))return;
        const c=context(),selected=scope(),ticket=state.lifecycleTicket;state.saving=true;
        try{await readTaskDeletion(task,receipt,c,selected,ticket);}
        catch(error){if(taskContextCurrent(c,selected,ticket)){receipt.state='unknown';notify('ยังยืนยันผลการลบไม่ได้ กรุณาตรวจสอบอีกครั้ง');}}
        finally{if(taskContextCurrent(c,selected,ticket)){state.saving=false;if(findTask(task.id)&&state.activeTaskId===task.id)openDeleteTask();}}
    }
    async function handleDeleteTask(event) {
        event.preventDefault();syncTaskContext();const task=findTask(state.activeTaskId);
        if(state.saving||!task||!canManageTask(task)||!validLifecycleIdentity(task))return;
        if(String(new FormData(event.target).get('taskCode')||'')!==task.taskCode){notify('รหัสงานไม่ตรง กรุณาพิมพ์รหัสงานให้ครบ');return;}
        if(state.imageRetries?.[task.id]){notify('กรุณาลองอัปโหลดรูปเดิมให้สำเร็จก่อนลบงาน');return;}
        const existing=resumeDeletion(task);
        if(task.deletionPending&&!existing){notify('ยังตรวจสอบคำขอลบงานไม่ได้ กรุณาโหลดข้อมูลล่าสุด');return;}
        const receipt=existing||{payload:{...lifecycleIdentity(task),requestId:crypto.randomUUID()},state:'unknown'};
        state.deletionRequests[task.id]=receipt;
        const c=context(),selected=scope(),ticket=state.lifecycleTicket;state.saving=true;
        let readNotStarted=false;
        event.target.querySelectorAll?.('input,button').forEach(control=>control.disabled=true);
        try {
            if(existing){const result=await readTaskDeletion(task,receipt,c,selected,ticket);if(!result||result==='completed')return;readNotStarted=result==='not_started';}
            const result=await window.AkraSupabaseKPI.deleteKanbanTask(c.token,receipt.payload);
            if(!taskContextCurrent(c,selected,ticket))return;
            if(!matchingDeletion(result,receipt.payload)||(result.deleted!==true&&result.state!=='pending'))throw Error('invalid_response');
            if(result.deleted===true)completeTaskDeletion(task,receipt);else receipt.state='pending';
        }catch(error) {
            if(!taskContextCurrent(c,selected,ticket))return;
            if(['task_delete_not_ready','image_upload_pending','record_conflict','invalid_payload','permission_denied'].includes(error.reason)) {
                if(!existing||readNotStarted&&['record_conflict','task_delete_not_ready'].includes(error.reason))delete state.deletionRequests[task.id];
                notify(error.reason==='task_delete_not_ready'?'ระบบลบงานยังไม่พร้อมใช้งาน กรุณาลองใหม่ภายหลัง':error.reason==='image_upload_pending'?'กรุณาลองอัปโหลดรูปเดิมให้สำเร็จก่อนลบงาน':readNotStarted?'ข้อมูลเปลี่ยนและยังไม่ได้เริ่มลบ กรุณาตรวจงานล่าสุดและยืนยันรหัสอีกครั้ง':'ลบงานไม่ได้ ข้อมูลหรือสิทธิ์เปลี่ยน กรุณาโหลดข้อมูลล่าสุด');
                if(error.reason==='record_conflict')await loadKanbanBoard();
                return;
            }
            receipt.state='unknown';
            try{await readTaskDeletion(task,receipt,c,selected,ticket);}
            catch(readError){if(taskContextCurrent(c,selected,ticket))notify('ยังยืนยันผลการลบไม่ได้ กรุณาตรวจสอบอีกครั้ง');}
        }finally {
            if(taskContextCurrent(c,selected,ticket)){state.saving=false;if(findTask(task.id)&&state.activeTaskId===task.id){if(state.deletionRequests[task.id])openDeleteTask();else openTask(task.id);}}
        }
    }


    function renderImages(task,images=[]){
        const container=document.getElementById('kb-task-images');if(!container)return;
        const retry=state.imageRetries?.[task.id];
        container.innerHTML=`<div class="flex items-center justify-between gap-2 mb-2"><h3 class="text-xs font-bold text-slate-800">รูปภาพ (${task.attachments.length}/10)</h3>${canEdit(task)?`<label class="relative inline-flex items-center px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-xs font-bold cursor-pointer focus-within:ring-2 focus-within:ring-blue-500">เพิ่มรูปภาพ<input id="kb-image-input" aria-label="เพิ่มรูปภาพ" type="file" accept="image/jpeg,image/png,image/webp" ${state.saving||retry||task.attachments.length>=10?'disabled':''} onchange="window.KpiKanbanBoard.uploadImage(this)" class="absolute inset-0 opacity-0 w-full cursor-pointer"></label>`:''}</div><p class="text-[11px] text-slate-500 mb-3">JPG, PNG, WebP · สูงสุด 10 รูป · ย่อขนาดก่อนอัปโหลด</p><div id="kb-image-status" role="status" class="text-xs text-slate-700 mb-2">${state.saving?'กำลังบันทึกรูปภาพ...':''}</div>${retry?'<div class="mb-3 text-xs text-amber-800">ยังยืนยันการอัปโหลดไม่ได้ <button type="button" onclick="window.KpiKanbanBoard.retryImage()" class="underline font-bold px-2 py-2" '+(state.saving?'disabled':'')+'>ลองบันทึกรูปเดิมอีกครั้ง</button></div>':''}<div class="grid grid-cols-2 sm:grid-cols-3 gap-3">${task.attachments.map(image=>{
            const signed=images.find(row=>row.id===image.id);
            return `<figure class="min-w-0"><button type="button" ${signed?'':'disabled'} aria-label="ดูรูป ${esc(image.name)}" onclick="window.KpiKanbanBoard.openImage(${jsArg(image.id)})" class="w-full h-28 rounded-lg overflow-hidden bg-slate-100 border border-slate-200 focus-visible:ring-2 focus-visible:ring-blue-500">${signed?`<img src="${esc(signed.url)}" alt="${esc(image.name)}" class="w-full h-full object-cover" loading="lazy" referrerpolicy="no-referrer">`:'<span class="text-xs text-slate-600">กำลังโหลดรูป...</span>'}</button><figcaption class="mt-1 text-[11px] text-slate-700 truncate" title="${esc(image.name)}">${esc(image.name)}</figcaption>${canEdit(task)?`<button type="button" ${state.saving?'disabled':''} onclick="window.KpiKanbanBoard.removeImage(${jsArg(image.id)})" class="text-xs text-red-700 px-1 py-2 underline">ลบรูป</button>`:''}</figure>`;
        }).join('')}</div>${!task.attachments.length?'<p class="text-xs text-slate-500 py-3">ยังไม่มีรูปภาพแนบในงานนี้</p>':''}`;
    }
    function imageStateCurrent(c,id,ticket){return state.activeTaskId===id&&context().token===c.token&&context().branch===c.branch&&state.imageTicket===ticket;}
    const LINE_DELIVERY_LABELS = {
        not_queued:'ยังไม่ได้ส่ง LINE', pending:'รอส่ง LINE', sending:'กำลังส่ง LINE',
        accepted:'LINE รับคำขอแล้ว', failed:'ส่ง LINE ไม่สำเร็จ', expired:'คำขอส่ง LINE หมดอายุ',
        suppressed:'ยกเลิกการส่ง LINE สำหรับงานนี้'
    };
    const LINE_DELIVERY_REASONS = {
        dispatch_disabled:'ยังไม่ได้เปิดระบบส่งงาน LINE', no_route:'ยังไม่ได้ตั้งกลุ่มส่งงานสำหรับสาขานี้',
        route_disabled:'ยังไม่ได้เปิดส่งงานให้กลุ่มนี้',
        assignee_unlinked:'ผู้รับงานยังไม่ได้ผูกบัญชี LINE', membership_unverified:'ยังตรวจสอบสมาชิกกลุ่มไม่ได้',
        retry_pending:'รอลองส่งอีกครั้ง', provider_failed:'LINE ยังไม่พร้อมรับคำขอ',
        assignment_changed:'ผู้รับงานหรือสถานะงานเปลี่ยนแล้ว'
    };
    function deliveryStateCurrent(c,task,ticket) {
        const latest=findTask(task.id),current=context();
        return state.activeTaskId===task.id && state.deliveryTicket===ticket && current.token===c.token
            && current.branch===c.branch && current.userUid===c.userUid && latest?.dbId===task.dbId
            && latest?.revision===task.revision && latest?.owner===task.owner;
    }
    async function loadLineDelivery(task) {
        const c=context(),ticket=state.deliveryTicket=(state.deliveryTicket||0)+1;
        const status=document.getElementById('kb-line-delivery-status');
        if(status)status.textContent='กำลังตรวจสอบสถานะส่ง LINE...';
        try {
            if(!c.token || !task.dbId || !window.AkraSupabaseKPI?.getKanbanLineDelivery) throw Error('delivery_unavailable');
            const result=await window.AkraSupabaseKPI.getKanbanLineDelivery(c.token,{branch:task.branch,taskId:task.dbId});
            if(!deliveryStateCurrent(c,task,ticket))return;
            const label=Object.prototype.hasOwnProperty.call(LINE_DELIVERY_LABELS,result?.delivery?.state) ? LINE_DELIVERY_LABELS[result.delivery.state] : '';
            if(!label)throw Error('invalid_delivery_response');
            const reason=Object.prototype.hasOwnProperty.call(LINE_DELIVERY_REASONS,result.delivery.reason) ? LINE_DELIVERY_REASONS[result.delivery.reason] : '';
            const el=document.getElementById('kb-line-delivery-status');
            if(el)el.textContent=label+(reason?' · '+reason:'');
        } catch(_err) {
            if(deliveryStateCurrent(c,task,ticket)) {
                const el=document.getElementById('kb-line-delivery-status');
                if(el)el.textContent='ยังตรวจสอบสถานะส่ง LINE ไม่ได้ · ปิดแล้วเปิดงานอีกครั้งเพื่อตรวจสอบ';
            }
        }
    }
    async function loadImages(task){
        const c=context(),ticket=state.imageTicket=(state.imageTicket||0)+1;state.imageUrls=[];renderImages(task);
        if(!task.attachments.length)return;
        try{
            const result=await window.AkraSupabaseKPI.getTaskImages(c.token,{branch:task.branch,actionId:task.actionId});
            if(!imageStateCurrent(c,task.id,ticket))return;
            state.imageUrlContext={token:c.token,branch:c.branch};
            state.imageUrls=result.images.filter(image=>/^https:\/\/hgxrrskztbpejirrdpbq\.supabase\.co\/storage\/v1\/object\/sign\/kpi-task-images\//.test(image.url)||(window.location?.hostname==='127.0.0.1'&&(String(image.url).startsWith(window.location.origin+'/fixture-images/')||/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image.url))));
            renderImages(findTask(task.id)||task,state.imageUrls);
        }catch(_err){if(imageStateCurrent(c,task.id,ticket)){const el=document.getElementById('kb-image-status');if(el)el.textContent='โหลดรูปไม่สำเร็จ กรุณาปิดแล้วเปิดงานอีกครั้ง';}}
    }
    function imageBusy(value){
        if(value)state.imageShellContext={token:context().token,branch:context().branch,dirty:window.AkraModule?.getWorkState?.().dirty};
        else if(state.imageShellContext?.dirty&&state.imageShellContext.token===context().token&&state.imageShellContext.branch===context().branch)window.AkraModule?.markDirty?.();
        state.saving=value;
        const drawer=document.getElementById('kpi-task-drawer');for(const control of drawer?.querySelectorAll('button[type="submit"],input[type="checkbox"]')||[])control.disabled=value||!canEdit(findTask(state.activeTaskId)||{owner:null});
    }
    async function compressedImage(file){
        if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('รองรับเฉพาะ JPG, PNG และ WebP');
        if(file.size>15*1024*1024)throw Error('รูปต้นฉบับต้องไม่เกิน 15 MB');
        const bitmap=await window.createImageBitmap(file);
        try{
            const factor=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
            const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*factor));canvas.height=Math.max(1,Math.round(bitmap.height*factor));
            const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
            const base64=canvas.toDataURL('image/jpeg',0.85).split(',')[1];if(!base64||base64.length>2796204)throw Error('รูปมีขนาดใหญ่เกินไป กรุณาเลือกรูปอื่น');return base64;
        }finally{bitmap.close?.();}
    }
    async function saveImageRequest(task,c,payload){
        const selected=scope(),ticket=state.lifecycleTicket;
        try{
            const res=await window.AkraSupabaseKPI.uploadTaskImage(c.token,payload);
            if(!taskContextCurrent(c,selected,ticket))return;
            const next=normalizeTask({...res.task,branch:task.branch});const idx=state.tasks.findIndex(t=>t.id===task.id);if(idx>=0)state.tasks[idx]=next;
            delete state.imageRetries?.[task.id];renderBoard();window.onKpiTaskChanged?.(next);notify('เพิ่มรูปภาพแล้ว');if(state.activeTaskId===task.id)await loadImages(next);
        }catch(err){
            if(!taskContextCurrent(c,selected,ticket))return;
            if(['record_conflict','image_limit_reached','invalid_image','image_too_large','permission_denied','cannot_edit_other_tasks'].includes(err.reason)){delete state.imageRetries?.[task.id];notify('บันทึกรูปไม่ได้ ข้อมูลหรือสิทธิ์อาจเปลี่ยน กรุณาปิดแล้วเปิดงานใหม่');}
            else{(state.imageRetries??={})[task.id]={token:c.token,branch:c.branch,payload};notify('ยังยืนยันการอัปโหลดไม่ได้ กดลองบันทึกรูปเดิมอีกครั้ง');}
        }finally{
            if(taskContextCurrent(c,selected,ticket)){imageBusy(false);if(state.activeTaskId===task.id)renderImages(findTask(task.id)||task,state.imageUrls||[]);}
        }
    }
    async function uploadImage(input){
        const task=findTask(state.activeTaskId),c=context(),file=input.files?.[0];if(!task||!file||state.saving||!canEdit(task))return;
        const selected=scope(),ticket=state.lifecycleTicket;
        if(state.imageRetries?.[task.id]){notify('กรุณาลองบันทึกรูปเดิมให้เสร็จก่อน');return;}
        imageBusy(true);renderImages(task,state.imageUrls||[]);
        try{
            const base64=await compressedImage(file);
            if(!taskContextCurrent(c,selected,ticket))return;
            await saveImageRequest(task,c,{branch:task.branch,actionId:task.actionId,imageId:crypto.randomUUID(),fileName:file.name.slice(0,180),mimeType:'image/jpeg',base64,expectedRevision:task.revision});
        }catch(err){if(taskContextCurrent(c,selected,ticket)){imageBusy(false);notify(/^(รองรับ|รูป)/.test(err.message)?err.message:'อ่านรูปไม่สำเร็จ กรุณาเลือกรูปอื่น');if(state.activeTaskId===task.id)renderImages(task,state.imageUrls||[]);}}
    }
    async function retryImage(){
        const task=findTask(state.activeTaskId),retry=state.imageRetries?.[task?.id],c=context();if(!task||!retry||state.saving||!canEdit(task))return;
        if(retry.token!==c.token||retry.branch!==c.branch){delete state.imageRetries[task.id];notify('เซสชันเปลี่ยน กรุณาเลือกรูปใหม่');return;}
        imageBusy(true);renderImages(task,state.imageUrls||[]);await saveImageRequest(task,c,retry.payload);
    }
    async function removeImage(id){
        const task=findTask(state.activeTaskId),c=context();if(!task||state.saving||!canEdit(task))return;
        const selected=scope(),ticket=state.lifecycleTicket;
        return window.BMDialog.run('remove-task-image:'+task.id+':'+id, 'ต้องการลบรูปภาพนี้ออกจากงานหรือไม่?', async () => {
        if(!taskContextCurrent(c,selected,ticket)||state.activeTaskId!==task.id||findTask(task.id)!==task||state.saving||!canEdit(task))return;
        imageBusy(true);renderImages(task,state.imageUrls||[]);
        try{
            const res=await window.AkraSupabaseKPI.removeTaskImage(c.token,{branch:task.branch,actionId:task.actionId,imageId:id,expectedRevision:task.revision});
            if(!taskContextCurrent(c,selected,ticket))return;
            const next=normalizeTask({...res.task,branch:task.branch}),idx=state.tasks.findIndex(t=>t.id===task.id);if(idx>=0)state.tasks[idx]=next;
            renderBoard();window.onKpiTaskChanged?.(next);notify('ลบรูปภาพแล้ว');if(state.activeTaskId===task.id)await loadImages(next);
        }catch(_err){if(taskContextCurrent(c,selected,ticket))notify('ลบรูปไม่สำเร็จ กรุณาปิดแล้วเปิดงานเพื่อตรวจข้อมูลล่าสุด');}
        finally{if(taskContextCurrent(c,selected,ticket)){imageBusy(false);if(state.activeTaskId===task.id)renderImages(findTask(task.id)||task,state.imageUrls||[]);}}
        });
    }
    function closeImage(){const viewer=document.getElementById('kb-image-viewer');viewer?.classList.add('hidden');if(viewer)viewer.innerHTML='';state.imageFocus?.focus?.();}
    function openImage(id){
        const image=state.imageUrls?.find(row=>row.id===id),viewer=document.getElementById('kb-image-viewer');if(!image||!viewer||state.imageUrlContext?.token!==context().token||state.imageUrlContext?.branch!==context().branch)return;
        if(Date.now()>=image.expiresAt){const task=findTask(state.activeTaskId);if(task)loadImages(task);notify('ลิงก์รูปหมดอายุ กดเปิดรูปอีกครั้งหลังโหลดเสร็จ');return;}
        state.imageFocus=document.activeElement;
        viewer.innerHTML=`<div class="relative w-full h-full flex items-center justify-center"><button type="button" aria-label="ปิดรูปภาพ" onclick="window.KpiKanbanBoard.closeImage()" class="absolute top-0 right-0 p-3 rounded-lg bg-white text-slate-900 font-bold">ปิด</button><img src="${esc(image.url)}" alt="${esc(image.name)}" class="max-w-full max-h-[85vh] object-contain" referrerpolicy="no-referrer"></div>`;
        viewer.classList.remove('hidden');viewer.querySelector?.('button')?.focus();
    }
    document.addEventListener('keydown',event=>{
        const viewer=document.getElementById('kb-image-viewer');if(!viewer||viewer.classList.contains('hidden'))return;
        if(event.key==='Escape'){event.preventDefault();closeImage();}
        if(event.key==='Tab'){event.preventDefault();viewer.querySelector?.('button')?.focus();}
    });

    function normalizeTask(t) {
        const rawStatus = String(t.status || 'Open').toLowerCase();
        let status = 'open';
        if (rawStatus === 'in progress' || rawStatus === 'progress') status = 'progress';
        else if (rawStatus === 'blocked') status = 'blocked';
        else if (rawStatus === 'resolved' || rawStatus === 'completed' || rawStatus === 'done') status = 'done';

        return {
            id: `${t.branch||context().branch}::${t.actionId || t.action_id || t.id}`,
            branch:t.branch||context().branch,
            dbId: t.id || t.dbId,
            actionId: t.actionId || t.action_id || t.id,
            taskCode: t.taskCode || t.task_code || t.actionId || t.action_id || t.id,
            title: t.title || t.action_name || t.actionName || '',
            detail: t.detail || t.action_plan || t.actionPlan || '',
            owner: t.ownerUid || t.owner_uid || '',
            ownerName: t.ownerName || t.owner_name || t.owner || t.display_owner || t.responsible || '',
            category: t.category || 'คลังสินค้า',
            priority: ['high','critical'].includes(String(t.priority||'').toLowerCase()) ? 'high' : 'normal',
            area: t.area || 'คลังสินค้า',
            status: status,
            rawStatus: rawStatus==='cancelled'?'Cancelled':String(t.status||'Open'),
            isArchived: t.isArchived===true || t.is_archived===true,
            deletionPending: t.deletionPending===true || t.deletePending===true,
            deletionRequestId: t.deletionRequestId || null,
            deletionExpectedRevision: t.deletionExpectedRevision ?? null,
            due: t.due_date || t.dueDate || '',
            noDeadline: t.noDeadline === true || t.dueDate === null || t.due_date === null,
            createdDate: t.createdDate ?? t.created_at ?? '',
            resolutionDate: t.resolutionDate ?? t.resolved_at ?? '',
            createdMonth: timestampMonth(t.createdDate ?? t.created_at),
            resolutionMonth: timestampMonth(t.resolutionDate ?? t.resolved_at),
            next: t.next_step || t.nextStep || '',
            blocked: t.blocked_reason || t.blockedReason || '',
            revision: t.revision ?? 0,
            note: t.resolution_note || t.resolutionNote || t.note || '',
            checklist: Array.isArray(t.checklist) ? t.checklist.map(c=>({...c,done:c.done ?? c.completed ?? false})) : [],
            comments: Array.isArray(t.comments) ? t.comments : [],
            history: Array.isArray(t.activityLog) ? t.activityLog : (Array.isArray(t.activity_log) ? t.activity_log : (Array.isArray(t.history) ? t.history : [])),
            sourceIssueId: t.source_issue_id || t.sourceIssueId || null,
            attachments: Array.isArray(t.attachments) ? t.attachments : []
        };
    }

    function getEmployees(branch) { return (state.employees || context().employees || []).map(e=>({...e,uid:e.employeeUid||e.uid})).filter(e=>e.uid && (!branch || e.branch===branch)); }

    function resolveEmployeeName(uid,branch) {
        const emp = getEmployees(branch).find(e => String(e.uid || '').toLowerCase() === String(uid || '').toLowerCase() || String(e.name || '').toLowerCase() === String(uid || '').toLowerCase());
        return emp ? emp.name : (uid || 'ไม่ระบุ');
    }

    function isOverdue(task) {
        if (task.status === 'done') return false;
        if (!task.due) return false;
        const today = typeof window.getTodayBangkokDateStr === 'function' ? window.getTodayBangkokDateStr() : new Date().toISOString().slice(0, 10);
        return task.due < today;
    }

    function hasNextStep(value) {
        const text = String(value || '').trim();
        return !!text && !['รอเริ่มดำเนินงาน', 'ดำเนินการตามแผน'].includes(text.replace(/\s+/g, ' '));
    }

    function needsNextStep(status) { return status === 'progress' || status === 'blocked'; }

    function renderNextStep(task) {
        if (task.status === 'done') return '';
        return `<div class="mt-1.5 mb-2 text-[11px] ${hasNextStep(task.next) ? 'text-slate-700' : 'text-amber-800'}"><span class="font-medium">ขั้นถัดไป:</span> ${hasNextStep(task.next) ? esc(task.next) : 'ยังไม่ระบุขั้นถัดไป'}</div>`;
    }

    function formatDate(dateStr) {
        if (!dateStr) return '—';
        try {
            return window.BMDateDisplay.date(dateStr);
        } catch (_) {
            return dateStr;
        }
    }

    function notify(msg) {
        if (typeof window.showToast === 'function') {
            window.showToast(msg);
        } else {
            console.log('[Kanban Toast]', msg);
        }
    }

    async function loadKanbanBoard(options) {
        syncMonthIdentity();syncTaskContext();closeDrawer();
        state.lifecycleTicket=(state.lifecycleTicket||0)+1;state.saving=false;
        const c=context(),selected=scope(),archive=state.view==='archive';
        const cacheKey=JSON.stringify([c.token,c.branch,String(c.userUid||'').toLowerCase(),selected,archive]);
        if(options&&typeof options==='object'&&options.cached===true&&c.token&&!state.loadError&&state.cacheKey===cacheKey&&state.cacheAt&&(Date.now()-state.cacheAt)<60000){
            renderBranchScope();populateOwnerSelect();renderBoard();return;
        }
        const ticket=(state.loadTicket||0)+1; state.loadTicket=ticket;
        const pendingContent=document.getElementById('kb-board-content');
        if(pendingContent?.querySelector?.('[data-kpi-read-retry]')) pendingContent.innerHTML='<p role="status" class="p-6 text-slate-700">กำลังโหลดบอร์ดงาน…</p>';
        try {
            if (!c.token) throw Error('session_required');
            renderBranchScope();
            const results=await Promise.all(scopedBranches().map(async branch=>({branch,res:await window.AkraSupabaseKPI.getKanbanBoard(c.token,branch,{includeArchived:archive})})));
            if(ticket!==state.loadTicket||c.token!==context().token||c.branch!==context().branch||c.userUid!==context().userUid||selected!==scope()||archive!==(state.view==='archive'))return;
            if(results.some(({res})=>!Array.isArray(res.tasks)))throw Error('invalid_response');
            state.tasks=results.flatMap(({branch,res})=>res.tasks.map(t=>normalizeTask({...t,branch})));
            state.incomingIssues=results.flatMap(({branch,res})=>(res.incomingIssues||[]).map(i=>({...i,branch,id:branch+'::'+i.id,sourceId:i.id,taskId:i.taskId?branch+'::'+i.taskId:null})));
            state.employees=results.flatMap(({branch,res})=>(res.employees||c.employees||[]).map(e=>({...e,branch})));
            state.issueReady=results.every(({res})=>res.issueIntegrationReady===true);
            state.cacheAt=Date.now();state.cacheKey=cacheKey;state.loadError=false;
            populateOwnerSelect(); renderBoard();
        } catch(err) {
            if(ticket!==state.loadTicket||c.token!==context().token||c.branch!==context().branch||c.userUid!==context().userUid||selected!==scope()||err?.reason==='session_changed'||err?.reason==='request_cancelled')return;
            state.cacheAt=0;state.loadError=true;
            state.tasks=[];state.incomingIssues=[];
            state.employees=[];
            const summary=document.getElementById('kb-summary');if(summary)summary.textContent='';
            const content=document.getElementById('kb-board-content');
            const failure=window.AkraSupabaseKPI.describeReadError?.(err);
            if(content)content.innerHTML=failure ? `<div role="alert" class="p-6 text-slate-700 bg-slate-50 rounded-xl"><strong>${failure.title}</strong><p>${failure.body}</p><button type="button" ${failure.retry ? 'data-kpi-read-retry' : ''} class="mt-3 px-3 py-2 border rounded-lg font-bold" onclick="${failure.retry ? 'this.disabled=true;window.KpiKanbanBoard.loadKanbanBoard(true)' : "window.AkraModule.home('https://akra-web.github.io/Main/')"}">${failure.retry ? 'ลองอีกครั้ง' : 'กลับหน้าหลัก'}</button></div>` : '<p role="alert" class="p-6 text-red-700 bg-red-50 rounded-xl">โหลดบอร์ดไม่สำเร็จ กรุณารีเฟรชข้อมูลหรือตรวจสอบสิทธิ์</p>';
        }
    }

    async function openFromDashboard(actionId,branch){
        const c=context();if(!branches().includes(branch)||state.saving)return;
        const ticket=state.dashboardOpenTicket=(state.dashboardOpenTicket||0)+1;
        state.branchScope=branch;await loadKanbanBoard();
        if(ticket!==state.dashboardOpenTicket||context().token!==c.token||context().branch!==c.branch)return;
        const task=state.tasks.find(t=>t.actionId===actionId&&t.branch===branch);
        if(!task){notify('ไม่พบงานหรือไม่มีสิทธิ์ดูงานนี้ กรุณารีเฟรช');return;}
        openTask(task.id);
    }

    function populateOwnerSelect() {
        const select = document.getElementById('kb-filter-owner');
        if (!select) return;
        const currentUid = String(context().userUid || '').toLowerCase();
        let html = '<option value="">ทุกคน</option>';
        const seen = new Set();
        getEmployees().forEach(e => {
            const uid = String(e.uid).trim().toLowerCase();
            if (seen.has(uid)) return;
            seen.add(uid);
            const isMe = String(e.uid || '').toLowerCase() === currentUid || String(e.name || '').toLowerCase() === currentUid;
            html += `<option value="${esc(e.uid)}">${esc(e.name)}${isMe ? ' (ฉัน)' : ''}</option>`;
        });
        select.innerHTML = html;
        select.value = state.ownerFilter;
    }

    function baseFilteredTasks() {
        const q = state.search.trim().toLowerCase();
        const currentUid = String(context().userUid || '').toLowerCase();
        return state.tasks.filter(t => {
            if(state.view==='archive'?!t.isArchived:t.isArchived||t.rawStatus==='Cancelled')return false;
            if (q && !`${t.title} ${t.detail} ${t.taskCode} ${t.id}`.toLowerCase().includes(q)) return false;
            if (state.ownerFilter && t.owner !== state.ownerFilter && String(t.ownerName).toLowerCase() !== state.ownerFilter.toLowerCase()) return false;
            if (state.categoryFilter && t.category !== state.categoryFilter) return false;
            if (state.view === 'mine') {
                const isMe = String(t.owner).toLowerCase() === currentUid || String(t.ownerName).toLowerCase() === currentUid;
                if (!isMe) return false;
            }
            return true;
        });
    }
    function matchesStatusFilters(task) {
        return (!state.overdueOnly||isOverdue(task)) && (!state.blockedOnly||task.status==='blocked');
    }
    function filteredTasks() { return baseFilteredTasks().filter(t=>state.view==='archive'||matchesMonth(t)&&matchesStatusFilters(t)); }

    function renderBoard() {
        syncMonthIdentity();syncTaskContext();
        const container = document.getElementById('kb-board-content');
        if (!container) return;

        const filtered = filteredTasks();
        const monthBase = baseFilteredTasks().filter(matchesMonth);
        const totalOpen = filtered.filter(t => t.status !== 'done').length;
        const overdueCount = monthBase.filter(isOverdue).length;
        const unknownCount = baseFilteredTasks().filter(t=>t.status==='done'&&!t.resolutionMonth&&matchesStatusFilters(t)).length;
        renderMonthControls(unknownCount);
        const archiveButton=document.getElementById('kb-archive-view');if(archiveButton)archiveButton.classList.toggle('hidden',!context().can('manageTeamTasks'));

        const summaryEl = document.getElementById('kb-summary');
        if (summaryEl) {
            summaryEl.textContent = state.view==='archive'?`${filtered.length} งานที่เก็บไว้ · คืนงานเพื่อแก้ไข`:`${filtered.length} งาน (${totalOpen} งานที่เปิดอยู่)${['all','unknown'].includes(state.month)?'':` · ค้างจากเดือนก่อน ${filtered.filter(isCarryover).length} งาน`}`;
        }

        const overdueCountEl = document.getElementById('kb-overdue-count');
        if (overdueCountEl) overdueCountEl.textContent = overdueCount;
        const blockedCountEl = document.getElementById('kb-blocked-count');
        if (blockedCountEl) blockedCountEl.textContent = monthBase.filter(t => t.status === 'blocked').length;

        if (state.view === 'list' || state.view === 'mine' || state.view === 'archive') {
            container.innerHTML = renderListView(filtered);
        } else {
            container.innerHTML = renderKanbanView(filtered);
            setupDragAndDrop();
        }
    }

    function setMobileLane(laneId) {
        if (!['issue', 'open', 'progress', 'blocked', 'done'].includes(laneId)) return;
        state.mobileLane = laneId;
        renderBoard();
    }

    function renderKanbanView(filtered) {
        const q = state.search.trim().toLowerCase();
        const pendingIssuesCount = (state.issueReady ? state.incomingIssues : []).filter(i => {
            if (i.taskId) return false;
            if (q && !`${i.title} ${i.description}`.toLowerCase().includes(q)) return false;
            if (state.categoryFilter && i.category !== state.categoryFilter) return false;
            return true;
        }).length;
        const lanes = [
            { id: 'issue', label: 'ปัญหาแจ้งเข้า', dotClass: 'bg-purple-600', count: state.issueReady ? pendingIssuesCount : '—' },
            ...STATUSES.map(s => ({ id: s.id, label: s.label, dotClass: s.dotClass, count: filtered.filter(t => t.status === s.id).length }))
        ];
        return `
            <div class="kb-mobile-lane-pills flex items-center gap-1.5 overflow-x-auto pb-2 mb-2" role="tablist" aria-label="เลือกคอลัมน์สถานะบอร์ดงาน">
                ${lanes.map(l => {
                    const active = state.mobileLane === l.id;
                    return `
                        <button type="button" role="tab" aria-selected="${active}" onclick="window.KpiKanbanBoard.setMobileLane(${jsArg(l.id)})" class="kb-mobile-lane-pill shrink-0 px-3 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${active ? 'bg-blue-600 text-white border-blue-600 shadow-sm' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}">
                            <span class="w-2 h-2 rounded-full ${l.dotClass}"></span>
                            <span>${esc(l.label)}</span>
                            <span class="kb-pill-count px-1.5 py-0.5 rounded-full text-[10px] font-num ${active ? 'text-white' : 'bg-slate-100 text-slate-700'}">${l.count}</span>
                        </button>
                    `;
                }).join('')}
            </div>
            <div class="kanban-grid grid grid-cols-1 md:grid-cols-5 gap-3.5 items-start overflow-x-auto pb-4">
                ${renderIntakeLane()}
                ${STATUSES.map(s => renderColumn(s, filtered.filter(t => t.status === s.id))).join('')}
            </div>
        `;
    }

    function renderIntakeLane() {
        const q = state.search.trim().toLowerCase();
        const issues = (state.issueReady ? state.incomingIssues : []).filter(i => {
            if (q && !`${i.title} ${i.description}`.toLowerCase().includes(q)) return false;
            if (state.categoryFilter && i.category !== state.categoryFilter) return false;
            return true;
        });
        const pending = issues.filter(i => !i.taskId);
        const claimed = issues.filter(i => i.taskId);

        return `
            <section class="column issue-column rounded-2xl p-3 border border-purple-200/70 bg-[#eee8fa] min-h-[440px] flex flex-col${state.mobileLane === 'issue' ? '' : ' kb-mobile-lane-hidden'}" aria-label="ปัญหาแจ้งเข้า">
                <div class="flex items-center justify-between pb-2 mb-2 border-b border-purple-200">
                    <div class="flex items-center gap-2 font-bold text-xs text-purple-900">
                        <span class="w-2.5 h-2.5 rounded-full bg-purple-600 inline-block"></span>
                        <span>ปัญหาแจ้งเข้า</span>
                        <span class="px-2 py-0.5 rounded-full bg-purple-200 text-purple-800 text-[11px] font-bold font-num">${state.issueReady ? pending.length : '—'}</span>
                    </div>
                    <i class="fa-solid fa-inbox text-purple-600 text-sm"></i>
                </div>
                <p class="text-[11px] text-purple-700 mb-2.5 font-medium">${state.issueReady ? 'จากระบบแจ้งปัญหา' : 'รอเชื่อมระบบแจ้งปัญหา'}</p>
                <div class="space-y-2.5 flex-1">
                    ${pending.map(i => `
                        <article class="bg-white rounded-xl p-3 border border-purple-200 shadow-sm text-xs hover:border-purple-400 transition-all">
                            <div class="flex items-center justify-between gap-1 mb-1.5">
                                <span class="text-[10px] font-bold text-purple-800">${esc(i.id.replace('ISS-DEMO-', 'IS-'))}</span>
                                <span class="text-[10px] px-2 py-0.5 rounded font-bold ${i.priority === 'high' ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-slate-100 text-slate-700'}">${i.priority === 'high' ? 'สำคัญสูง' : 'ปกติ'}</span>
                            </div>
                            <h4 class="font-bold text-slate-900 leading-snug mb-1">${esc(i.title)}</h4>
                            <p class="text-[11px] text-slate-600 leading-relaxed line-clamp-2 mb-2">${esc(i.description)}</p>
                            <div class="space-y-0.5 text-[10px] text-slate-500 mb-2">
                                <div class="flex items-center gap-1.5"><i class="fa-solid fa-location-dot text-slate-400 w-3"></i><span>${esc(i.area)}</span></div>
                                <div class="flex items-center gap-1.5"><i class="fa-solid fa-user text-slate-400 w-3"></i><span>${esc(i.reporter)}</span></div>
                            </div>
                            <button type="button" onclick="window.KpiKanbanBoard.openClaimIssueModal(${jsArg(i.id)})" class="w-full py-1.5 px-2 rounded-lg bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 font-bold text-[11px] flex items-center justify-center gap-1.5 transition-all">
                                <i class="fa-solid fa-hand"></i>
                                <span>รับงานนี้</span>
                            </button>
                        </article>
                    `).join('') || (state.issueReady
                        ? '<div class="text-center py-8 text-purple-700 text-xs">ไม่มีปัญหารอรับงาน</div>'
                        : '<div class="py-8 px-2 text-center text-purple-900 text-xs"><i class="fa-solid fa-plug text-xl mb-3" aria-hidden="true"></i><strong class="block mb-2">ยังไม่เชื่อมข้อมูล</strong><p class="text-purple-800 leading-relaxed">เมื่อเชื่อมระบบแล้ว ปัญหาที่แจ้งเข้ามาจะแสดงที่นี่ และทีมสามารถเลือกรับไปทำต่อในบอร์ดงานได้</p></div>')}
                </div>
                ${claimed.length ? `
                    <div class="mt-3 pt-2.5 border-t border-purple-200">
                        <strong class="text-[11px] text-purple-800 block mb-1">รับงานแล้ว (${claimed.length})</strong>
                        <div class="space-y-1">
                            ${claimed.map(i => `
                                <button type="button" onclick="window.KpiKanbanBoard.openTask(${jsArg(i.taskId)})" class="w-full text-left p-1.5 rounded bg-purple-50/80 hover:bg-purple-100 text-[10px] text-purple-900 flex items-center justify-between gap-1">
                                    <span class="min-w-0"><span class="block truncate">${esc(i.title)}</span><span class="block mt-1 font-bold">${esc(state.tasks.find(t=>t.id===i.taskId)?.ownerName || 'ดูผู้รับผิดชอบในงาน')} · ${esc(STATUSES.find(s=>s.id===state.tasks.find(t=>t.id===i.taskId)?.status)?.label || '')}</span></span>
                                    <i class="fa-solid fa-arrow-up-right-from-square text-purple-500 text-[9px]"></i>
                                </button>
                            `).join('')}
                        </div>
                    </div>
                ` : ''}
            </section>
        `;
    }

    function renderColumn(statusDef, tasks) {
        const bgColors = {
            open: 'bg-[#e9edf3] border-slate-300/80 text-slate-800',
            progress: 'bg-[#e0edff] border-blue-200 text-blue-900',
            blocked: 'bg-[#fff0cf] border-amber-200 text-amber-900',
            done: 'bg-[#dff3e7] border-emerald-200 text-emerald-900'
        };
        const badgeColors = {
            open: 'bg-slate-200 text-slate-800',
            progress: 'bg-blue-200 text-blue-800',
            blocked: 'bg-amber-200 text-amber-800',
            done: 'bg-emerald-200 text-emerald-800'
        };

        return `
            <section class="column rounded-2xl p-3 border ${bgColors[statusDef.id]} min-h-[440px] flex flex-col${state.mobileLane === statusDef.id ? '' : ' kb-mobile-lane-hidden'}" data-drop-status="${statusDef.id}" aria-label="${statusDef.label}">
                <div class="flex items-center justify-between pb-2 mb-2 border-b border-black/5">
                    <div class="flex items-center gap-2 font-bold text-xs">
                        <span class="w-2.5 h-2.5 rounded-full ${statusDef.dotClass} inline-block"></span>
                        <span>${statusDef.label}</span>
                        <span class="px-2 py-0.5 rounded-full ${badgeColors[statusDef.id]} text-[11px] font-bold font-num">${tasks.length}</span>
                    </div>
                    ${statusDef.id === 'open' ? `
                        <button type="button" onclick="window.KpiKanbanBoard.openNewTaskModal('open')" aria-label="เพิ่มงานใหม่" class="w-6 h-6 rounded-lg bg-white/70 hover:bg-white text-slate-600 hover:text-blue-600 flex items-center justify-center text-xs transition-all shadow-sm">
                            <i class="fa-solid fa-plus"></i>
                        </button>
                    ` : ''}
                </div>
                <div class="space-y-2.5 flex-1 drop-zone" data-status="${statusDef.id}">
                    ${tasks.map(t => renderTaskCard(t)).join('') || `<div class="text-center py-8 text-slate-400 text-xs">ยังไม่มีงานในสถานะนี้</div>`}
                </div>
                ${statusDef.id === 'open' ? `
                    <button type="button" onclick="window.KpiKanbanBoard.openNewTaskModal('open')" class="mt-3 w-full py-2 rounded-xl border border-dashed border-slate-300 hover:border-blue-400 hover:bg-white text-slate-600 hover:text-blue-600 font-bold text-xs flex items-center justify-center gap-1.5 transition-all">
                        <i class="fa-solid fa-plus"></i>
                        <span>เพิ่มงานใหม่</span>
                    </button>
                ` : ''}
            </section>
        `;
    }

    function renderTaskCard(t) {
        const overdue = isOverdue(t);
        const ownerName = (t.ownerName || resolveEmployeeName(t.owner));
        const initial = (ownerName || 'ก').slice(0, 1);
        const checkedCount = t.checklist.filter(c => c.done).length;

        return `
            <article class="task-card bg-white rounded-xl p-3.5 border border-slate-200/90 shadow-sm text-xs cursor-pointer hover:shadow-md hover:border-blue-400 transition-all active:scale-[0.99]"
                     tabindex="0"
                     role="button"
                     draggable="true"
                     data-task-id="${esc(t.id)}"
                     onclick="window.KpiKanbanBoard.openTask(${jsArg(t.id)})">
                <div class="flex items-center justify-between gap-1 mb-1.5">
                    <span title="${esc(t.taskCode)}" class="text-[10px] font-bold text-slate-400 font-num min-w-0 truncate">${esc(t.taskCode)}</span><span class="text-[10px] font-bold px-2 py-0.5 rounded bg-violet-50 text-violet-800 border border-violet-200 shrink-0">${esc(t.branch)}</span>
                    <span class="text-[10px] px-2 py-0.5 rounded font-bold ${t.priority === 'high' ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-blue-50 text-blue-700 border border-blue-200'}">
                        ${t.priority === 'high' ? 'สำคัญสูง' : 'ปกติ'}
                    </span>
                </div>
                <h4 class="font-bold text-slate-900 leading-snug mb-1 text-xs">${esc(t.title)}</h4>
                <div class="text-[11px] text-slate-500 mb-2">${esc(t.area)} · ${esc(t.category)}</div>
                ${renderMonthBadge(t)}
                ${t.sourceIssueId ? `
                    <div class="mb-2 px-2 py-1 rounded bg-purple-50 text-purple-700 text-[10px] font-bold flex items-center gap-1">
                        <i class="fa-solid fa-inbox text-[9px]"></i>
                        <span>จากเรื่อง ${esc(t.sourceIssueId.replace('ISS-DEMO-', 'IS-'))}</span>
                    </div>
                ` : ''}
                ${t.status === 'blocked' && t.blocked ? `
                    <div class="mb-2 p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-relaxed">
                        <div class="font-bold text-[10px] text-amber-700 flex items-center gap-1 mb-0.5">
                            <i class="fa-solid fa-triangle-exclamation"></i>
                            <span>ติดขัด / รอ:</span>
                        </div>
                        ${esc(t.blocked)}
                    </div>
                ` : ''}
                ${t.status === 'done' && t.note ? `
                    <div class="mb-2 p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] leading-relaxed">
                        <div class="font-bold text-[10px] text-emerald-700 flex items-center gap-1 mb-0.5">
                            <i class="fa-solid fa-circle-check"></i>
                            <span>ผลการทำงาน:</span>
                        </div>
                        ${esc(t.note)}
                    </div>
                ` : renderNextStep(t)}
                <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11px]">
                    <div class="flex items-center gap-1.5">
                        <span class="w-5 h-5 rounded-full bg-slate-200 text-slate-700 flex items-center justify-center font-bold text-[10px]">
                            ${esc(initial)}
                        </span>
                        <span class="font-medium text-slate-700 truncate max-w-[90px]">${esc(ownerName)}</span>
                    </div>
                    <span class="font-num text-[11px] ${overdue ? 'text-red-600 font-bold' : 'text-slate-500'}">
                        ${overdue ? 'เกินกำหนด · ' : ''}${formatDate(t.due)}
                    </span>
                </div>
                ${(t.checklist.length > 0 || t.comments.length > 0) ? `
                    <div class="flex items-center gap-3 mt-2 text-[10px] text-slate-400">
                        ${t.checklist.length > 0 ? `
                            <span class="flex items-center gap-1"><i class="fa-solid fa-list-check"></i>${checkedCount}/${t.checklist.length}</span>
                        ` : ''}
                        ${t.comments.length > 0 ? `
                            <span class="flex items-center gap-1"><i class="fa-solid fa-message"></i>${t.comments.length}</span>
                        ` : ''}
                    </div>
                ` : ''}
            </article>
        `;
    }

    function renderListView(filtered) {
        return `
            <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <div class="overflow-x-auto">
                    <table class="w-full text-xs text-left">
                        <thead class="bg-slate-50 text-slate-500 border-b border-slate-200">
                            <tr>
                                <th class="p-3.5 font-bold">งาน</th>
                                <th class="p-3.5 font-bold">ผู้รับผิดชอบ</th>
                                <th class="p-3.5 font-bold">สถานะ</th>
                                <th class="p-3.5 font-bold">กำหนดเสร็จ</th>
                                <th class="p-3.5 font-bold text-center">Checklist</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                            ${filtered.map(t => {
                                const statusDef = t.rawStatus==='Cancelled'?{label:'ยกเลิกแล้ว',badgeClass:'bg-slate-100 text-slate-700'}:STATUSES.find(s => s.id === t.status) || STATUSES[0];
                                const overdue = isOverdue(t);
                                return `
                                    <tr class="hover:bg-slate-50/80 transition-colors">
                                        <td class="p-3.5">
                                            <button type="button" onclick="window.KpiKanbanBoard.openTask(${jsArg(t.id)})" class="font-bold text-slate-900 hover:text-blue-600 text-left">
                                                ${esc(t.title)} <span class="text-[10px] text-violet-800">${esc(t.branch)}</span>
                                            </button>
                                            <div class="text-[11px] text-slate-400">${esc(t.taskCode)} · ${esc(t.area)} · ${esc(t.category)}</div>
                                            ${renderMonthBadge(t)}
                                            ${renderNextStep(t)}
                                        </td>
                                        <td class="p-3.5 text-slate-700">${esc((t.ownerName || resolveEmployeeName(t.owner)))}</td>
                                        <td class="p-3.5">
                                            <span class="px-2.5 py-1 rounded-full text-[10px] font-bold ${statusDef.badgeClass}">
                                                ${statusDef.label}
                                            </span>
                                        </td>
                                        <td class="p-3.5 font-num ${overdue ? 'text-red-600 font-bold' : 'text-slate-600'}">
                                            ${formatDate(t.due)}
                                        </td>
                                        <td class="p-3.5 text-center font-num text-slate-500">
                                            ${t.checklist.length ? `${t.checklist.filter(c => c.done).length}/${t.checklist.length}` : '—'}
                                        </td>
                                    </tr>
                                `;
                            }).join('') || '<tr><td colspan="5" class="p-8 text-center text-slate-400">ไม่พบงานที่ตรงกับตัวกรอง</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    }

    function setupDragAndDrop() {
        const cards = document.querySelectorAll('.task-card');
        const columns = document.querySelectorAll('.column[data-drop-status]');

        cards.forEach(card => {
            card.addEventListener('dragstart', e => {
                state.draggedTaskId = card.dataset.taskId;
                e.dataTransfer.setData('text/plain', state.draggedTaskId);
                card.classList.add('opacity-50');
            });
            card.addEventListener('dragend', () => {
                state.draggedTaskId = null;
                card.classList.remove('opacity-50');
                columns.forEach(col => col.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/50'));
            });
        });

        columns.forEach(col => {
            col.addEventListener('dragover', e => {
                e.preventDefault();
                col.classList.add('ring-2', 'ring-blue-500');
            });
            col.addEventListener('dragleave', () => {
                col.classList.remove('ring-2', 'ring-blue-500');
            });
            col.addEventListener('drop', async e => {
                e.preventDefault();
                col.classList.remove('ring-2', 'ring-blue-500');
                const taskId = state.draggedTaskId || e.dataTransfer.getData('text/plain');
                const targetStatus = col.dataset.dropStatus;
                if (!taskId || !targetStatus) return;

                const task = state.tasks.find(t => t.id === taskId);
                if (!task || !canEdit(task) || task.status === targetStatus) return;

                if (needsNextStep(targetStatus) && !hasNextStep(task.next)) {
                    openTask(taskId, targetStatus);
                    notify('กรุณาระบุขั้นถัดไป เช่น สิ่งที่จะทำและวันติดตาม ก่อนย้ายงาน');
                    return;
                }

                // Mandatory reasons check for blocked and done
                if (targetStatus === 'blocked' && !task.blocked) {
                    openTask(taskId, 'blocked');
                    notify('กรุณาระบุสิ่งที่ติดขัดหรือกำลังรอก่อนย้ายงาน');
                    return;
                }
                if (targetStatus === 'done' && !task.note) {
                    openTask(taskId, 'done');
                    notify('กรุณาสรุปผลการทำงานก่อนปิดงาน');
                    return;
                }

                await updateTaskStatus(task, targetStatus);
            });
        });
    }

    async function updateTaskStatus(task,nextStatus) {
        const saved=await persistTask({...task,status:nextStatus});
        if(saved&&!matchesMonth(saved)) notify('เปลี่ยนสถานะแล้ว · งานอยู่นอกเดือนที่เลือก ดูได้ที่ “ทั้งหมด”');
    }

    // Modal / Drawer system
    function showDrawer(html) {
        const backdrop = document.getElementById('kpi-task-drawer-backdrop');
        const drawer = document.getElementById('kpi-task-drawer');
        if (!backdrop || !drawer) return;

        state.deliveryTicket=(state.deliveryTicket||0)+1;
        drawer.innerHTML = html;
        backdrop.classList.remove('hidden');
        drawer.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
        drawer.focus();
    }

    function closeDrawer() {
        closeImage();state.imageTicket=(state.imageTicket||0)+1;state.imageUrls=[];
        state.imageUrlContext=null;state.imageFocus=null;
        state.deliveryTicket=(state.deliveryTicket||0)+1;
        const backdrop = document.getElementById('kpi-task-drawer-backdrop');
        const drawer = document.getElementById('kpi-task-drawer');
        if (backdrop) backdrop.classList.add('hidden');
        if (drawer) {drawer.classList.add('hidden');drawer.innerHTML='';}
        document.body.style.overflow = '';
        state.activeTaskId = null;
    }

    function invalidate() {
        state.loadTicket=(state.loadTicket||0)+1;state.lifecycleTicket=(state.lifecycleTicket||0)+1;
        state.dashboardOpenTicket=(state.dashboardOpenTicket||0)+1;state.saving=false;
        state.cacheAt=0;state.cacheKey='';state.loadError=false;
        state.tasks=[];state.incomingIssues=[];state.employees=[];state.deletionRequests={};state.imageRetries={};
        state.imageShellContext=null;state.draggedTaskId=null;state.taskContextKey=undefined;state.view='board';
        closeDrawer();renderBoard();
    }

    function openTask(id, forceStatus) {
        syncTaskContext();
        const t = findTask(id);
        if (!t) return;
        state.activeTaskId = t.id;
        resumeDeletion(t);
        const currentStatus = t.rawStatus==='Cancelled'?'cancelled':forceStatus || t.status;

        const ownerOptionsHtml = getEmployees(t.branch).map(e => `
            <option value="${esc(e.uid)}" ${String(e.uid) === String(t.owner) ? 'selected' : ''}>${esc(e.name)}</option>
        `).join('');

        const statusOptionsHtml = (t.rawStatus==='Cancelled'?[{id:'cancelled',label:'ยกเลิกแล้ว'},...STATUSES]:STATUSES).map(s => `
            <option value="${s.id}" ${s.id === currentStatus ? 'selected' : ''}>${s.label}</option>
        `).join('');

        const html = `
            <div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
                <span class="text-xs font-bold text-slate-500 font-num">${esc(t.taskCode)} · สาขา ${esc(t.branch)}</span>
                <button type="button" onclick="window.KpiKanbanBoard.closeDrawer()" class="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500">
                    <i class="fa-solid fa-xmark text-sm"></i>
                </button>
            </div>

            <h2 class="text-base font-bold text-slate-900 mb-2">${esc(t.title)}</h2>
            <div class="flex items-center gap-2 mb-3">
                <span class="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${esc(t.category)}</span>
                <span class="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${esc(t.area)}</span>
                <span class="text-[11px] font-bold px-2 py-0.5 rounded ${t.priority === 'high' ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700'}">
                    ${t.priority === 'high' ? 'สำคัญสูง' : 'ปกติ'}
                </span>
            </div>
            <p class="text-xs text-slate-600 leading-relaxed mb-4 whitespace-pre-wrap">${esc(t.detail)}</p>
            ${renderLifecycleControls(t)}

            <section class="mb-4 p-3 rounded-xl border border-slate-200 bg-slate-50" aria-label="สถานะส่งงานทาง LINE">
                <p id="kb-line-delivery-status" role="status" class="text-xs font-bold text-slate-700">กำลังตรวจสอบสถานะส่ง LINE...</p>
                <p class="text-xs text-slate-600 mt-1">สถานะส่ง LINE แยกจากสถานะงาน · LINE รับคำขอแล้วไม่ได้หมายถึงผู้รับอ่านแล้ว</p>
            </section>

            ${t.sourceIssueId ? `
                <div class="mb-4 p-2.5 rounded-xl bg-purple-50 border border-purple-200 text-purple-900 text-xs flex items-center justify-between">
                    <div class="flex items-center gap-2">
                        <i class="fa-solid fa-inbox text-purple-600"></i>
                        <button type="button" onclick="window.KpiKanbanBoard.openClaimIssueModal(${jsArg(t.branch+'::'+t.sourceIssueId)})">รับจากเรื่องแจ้งปัญหา: <strong>${esc(t.sourceIssueId.replace('ISS-DEMO-', 'IS-'))}</strong> · ดูต้นทาง</button>
                    </div>
                </div>
            ` : ''}

            <!-- Task Edit Form -->
            <form id="kb-edit-task-form" onsubmit="window.KpiKanbanBoard.handleSaveTask(event)" class="space-y-3.5 mb-6">
                <fieldset ${!canEdit(t)?'disabled':''} class="space-y-3.5">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">ผู้รับผิดชอบ</label>
                        <select name="owner" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                            ${ownerOptionsHtml}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">กำหนดเสร็จ</label>
                        <input type="date" name="due" value="${esc(t.due)}" ${t.noDeadline ? '' : 'required'} class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500"><small class="block text-xs text-slate-600">วันที่แสดงเป็น พ.ศ. · เลือกวันตามปฏิทินของอุปกรณ์</small>
                    </div>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-700 mb-1">สถานะงาน</label>
                    <select name="status" id="kb-edit-status" onchange="window.KpiKanbanBoard.handleStatusFieldChange(this.value)" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500">
                        ${statusOptionsHtml}
                    </select>
                </div>

                <div>
                    <label for="kb-next-input" class="block text-[11px] font-bold text-slate-700 mb-1">ขั้นถัดไป / วันติดตาม</label>
                    <input type="text" id="kb-next-input" name="next" value="${esc(hasNextStep(t.next) ? t.next : '')}" ${needsNextStep(currentStatus) ? 'required' : ''} aria-describedby="kb-next-help" placeholder="เช่น โทรตามช่าง 3 ต.ค." class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                    <p id="kb-next-help" class="mt-1 text-[11px] text-slate-600">ระบุสิ่งที่จะทำและวันติดตาม · จำเป็นเมื่อกำลังทำหรือติดขัด · กำหนดเสร็จของงานยังอยู่ช่องเดิม</p>
                </div>

                <div id="kb-blocked-field" class="${currentStatus === 'blocked' ? '' : 'hidden'}">
                    <label class="block text-[11px] font-bold text-amber-800 mb-1">
                        <i class="fa-solid fa-triangle-exclamation mr-1"></i>ติดขัด / รออะไร (จำเป็นเมื่อเลือกสถานะนี้)
                    </label>
                    <input type="text" name="blocked" id="kb-blocked-input" value="${esc(t.blocked)}" placeholder="ระบุสิ่งที่รอและกำหนดนัดติดตาม" class="w-full p-2 bg-amber-50 border border-amber-300 rounded-xl text-xs outline-none focus:ring-2 focus:ring-amber-500">
                </div>

                <div id="kb-resolution-field" class="${currentStatus === 'done' ? '' : 'hidden'}">
                    <label class="block text-[11px] font-bold text-emerald-800 mb-1">
                        <i class="fa-solid fa-circle-check mr-1"></i>ผลการทำงาน / สรุปการปิดงาน (จำเป็นก่อนปิดงาน)
                    </label>
                    <textarea name="note" id="kb-resolution-input" placeholder="สรุปสิ่งที่ทำเสร็จแล้ว..." class="w-full p-2 bg-emerald-50 border border-emerald-300 rounded-xl text-xs outline-none focus:ring-2 focus:ring-emerald-500 min-h-[70px]">${esc(t.note)}</textarea>
                </div>

                <div id="kb-form-error" class="hidden text-xs text-red-600 font-bold p-2 bg-red-50 rounded-lg"></div>

                <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-all">
                    <i class="fa-solid fa-check"></i>
                    <span>บันทึกการเปลี่ยนแปลง</span>
                </button>
                </fieldset>
            </form>

            <section id="kb-task-images" class="mb-6 pt-4 border-t border-slate-200" aria-label="รูปภาพแนบงาน"></section>

            <!-- Checklist Section -->
            <section class="mb-6 pt-4 border-t border-slate-200">
                <div class="flex items-center justify-between mb-2">
                    <h3 class="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                        <i class="fa-solid fa-list-check text-blue-600"></i>
                        <span>Checklist</span>
                    </h3>
                    <span class="text-[11px] text-slate-400 font-num">${t.checklist.filter(c => c.done).length}/${t.checklist.length}</span>
                </div>
                <div class="space-y-1.5 mb-2.5">
                    ${t.checklist.map((c, idx) => `
                        <div>
                        <div id="kb-checklist-view-${idx}" class="flex items-center gap-2">
                        <label class="flex-1 min-w-0 flex items-center gap-2 p-1.5 rounded-lg hover:bg-slate-50 text-xs cursor-pointer">
                            <input type="checkbox" ${c.done ? 'checked' : ''} ${!canEdit(t)?'disabled':''} onchange="window.KpiKanbanBoard.toggleChecklist(${idx}, this.checked)" class="rounded text-blue-600 focus:ring-blue-500 w-4 h-4">
                            <span class="break-words min-w-0 ${c.done ? 'line-through text-slate-400' : 'text-slate-700'}">${esc(c.text)}</span>
                        </label>
                        ${canEdit(t) ? `<button type="button" aria-label="แก้ไข Checklist ข้อ ${idx+1}" onclick="window.KpiKanbanBoard.editChecklistItem(${idx})" class="min-h-8 px-2 text-xs text-blue-600 hover:bg-blue-50 rounded-lg shrink-0">แก้ไข</button>` : ''}
                        </div>
                        ${canEdit(t) ? `<form id="kb-checklist-edit-${idx}" class="hidden p-2 rounded-xl border border-blue-200 bg-blue-50" onsubmit="window.KpiKanbanBoard.saveChecklistItem(event,${idx})">
                            <input type="text" name="item" aria-label="ข้อความ Checklist ข้อ ${idx+1}" value="${esc(c.text)}" required class="w-full p-2 bg-white border border-slate-200 rounded-lg text-xs focus:ring-2 focus:ring-blue-500">
                            <div class="flex justify-end gap-2 mt-2">
                                <button type="button" onclick="window.KpiKanbanBoard.cancelChecklistEdit(${idx})" class="px-3 py-2 text-xs text-slate-600 rounded-lg hover:bg-white">ยกเลิก</button>
                                <button type="submit" class="px-3 py-2 text-xs font-bold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-60">บันทึก</button>
                            </div>
                        </form>` : ''}
                        </div>
                    `).join('') || '<p class="text-xs text-slate-400 py-1">ยังไม่มีขั้นตอนย่อย</p>'}
                </div>
                ${canEdit(t)?`<form onsubmit="window.KpiKanbanBoard.addChecklistItem(event)" class="flex gap-2">
                    <input type="text" name="item" placeholder="เพิ่มขั้นตอนย่อย..." required class="flex-1 p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                    <button type="submit" class="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold">
                        <i class="fa-solid fa-plus"></i>
                    </button>
                </form>`:''}
            </section>

            <!-- Comments Section -->
            <section class="mb-6 pt-4 border-t border-slate-200">
                <h3 class="text-xs font-bold text-slate-800 flex items-center gap-1.5 mb-2.5">
                    <i class="fa-solid fa-message text-indigo-600"></i>
                    <span>ความคิดเห็น</span>
                </h3>
                <div class="space-y-2 mb-3 max-h-48 overflow-y-auto">
                    ${t.comments.map(c => `
                        <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs">
                            <div class="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                                <strong class="text-slate-700 font-bold">${esc(c.author)}</strong>
                                <span>${esc(c.time || '')}</span>
                            </div>
                            <p class="text-slate-700 whitespace-pre-wrap">${esc(c.text)}</p>
                        </div>
                    `).join('') || '<p class="text-xs text-slate-400 py-1">ยังไม่มีความคิดเห็น</p>'}
                </div>
                ${canEdit(t)?`<form onsubmit="window.KpiKanbanBoard.addComment(event)" class="space-y-2">
                    <textarea name="comment" placeholder="พิมพ์ความคิดเห็น หรืออัปเดตงาน..." required class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500 min-h-[60px]"></textarea>
                    <button type="submit" class="py-1.5 px-3 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold flex items-center gap-1.5">
                        <i class="fa-solid fa-paper-plane text-[10px]"></i>
                        <span>ส่งความคิดเห็น</span>
                    </button>
                </form>`:''}
            </section>

            <!-- History Log -->
            <section class="pt-4 border-t border-slate-200">
                <h3 class="text-xs font-bold text-slate-800 flex items-center gap-1.5 mb-2">
                    <i class="fa-solid fa-clock-rotate-left text-slate-400"></i>
                    <span>ประวัติงาน</span>
                </h3>
                <div class="space-y-1 text-[11px] text-slate-500">
                    ${t.history.map(h => `
                        <div class="flex items-start gap-1.5">
                            <i class="fa-solid fa-angle-right text-[10px] text-slate-400 mt-0.5"></i>
                            <span>${esc(typeof h==='string'?h:[h.details,h.actorUid,h.timestamp].filter(Boolean).join(' · '))}</span>
                        </div>
                    `).join('') || '<p class="text-xs text-slate-400">ไม่มีประวัติ</p>'}
                </div>
            </section>
        `;

        showDrawer(html);
        loadImages(t);
        loadLineDelivery(t);
        if(!canEdit(t)) { const form=document.getElementById('kb-edit-task-form'); form?.querySelectorAll('input,select,textarea,button[type="submit"]').forEach(el=>el.disabled=true); }
    }

    function handleStatusFieldChange(newStatus) {
        const blockedField = document.getElementById('kb-blocked-field');
        const resField = document.getElementById('kb-resolution-field');
        if (blockedField) blockedField.classList.toggle('hidden', newStatus !== 'blocked');
        if (resField) resField.classList.toggle('hidden', newStatus !== 'done');
        const nextInput = document.getElementById('kb-next-input');
        if (nextInput) nextInput.required = needsNextStep(newStatus);
    }

    async function handleSaveTask(e) {
        e.preventDefault();
        const form = e.target;
        const errEl = document.getElementById('kb-form-error');
        if (errEl) errEl.classList.add('hidden');

        const t = state.tasks.find(task => task.id === state.activeTaskId);
        if (!t) return;

        const formData = new FormData(form);
        const owner = formData.get('owner');
        if(!getEmployees(t.branch).some(employee=>employee.uid===owner)){notify('กรุณาเลือกผู้รับผิดชอบในสาขานี้');return;}
        const due = formData.get('due');
        const nextStatus = formData.get('status');
        const nextStep = (formData.get('next') || '').trim();
        const blocked = (formData.get('blocked') || '').trim();
        const note = (formData.get('note') || '').trim();

        if (needsNextStep(nextStatus) && !hasNextStep(nextStep)) {
            if (errEl) {
                errEl.textContent = 'กรุณาระบุขั้นถัดไป เช่น สิ่งที่จะทำและวันติดตาม ก่อนบันทึก';
                errEl.classList.remove('hidden');
            }
            return;
        }

        if (nextStatus === 'blocked' && !blocked) {
            if (errEl) {
                errEl.textContent = 'กรุณาระบุสิ่งที่ติดขัดหรือกำลังรอก่อนบันทึก';
                errEl.classList.remove('hidden');
            }
            return;
        }

        if (nextStatus === 'done' && !note) {
            if (errEl) {
                errEl.textContent = 'กรุณาสรุปผลการทำงานก่อนปิดงาน';
                errEl.classList.remove('hidden');
            }
            return;
        }

        const saved=await persistTask({...t,owner,ownerName:resolveEmployeeName(owner,t.branch),due,next:nextStep,blocked,note,status:nextStatus});
        if(saved){closeDrawer();notify('บันทึกการเปลี่ยนแปลงแล้ว'+(!matchesMonth(saved)?' · งานอยู่นอกเดือนที่เลือก ดูได้ที่ “ทั้งหมด”':''));}
    }

    async function toggleChecklist(index,done) {
        const t=state.tasks.find(t=>t.id===state.activeTaskId);if(!t||!t.checklist[index])return;
        const checklist=t.checklist.map((c,i)=>i===index?{...c,done}:c);
        const saved=await persistTask({...t,checklist});if(saved)openTask(saved.id);
    }

    function editChecklistItem(index) {
        const t=findTask(state.activeTaskId);if(state.saving||!t?.checklist[index]||!canEdit(t))return;
        const form=document.getElementById(`kb-checklist-edit-${index}`);
        const input=form?.querySelector('input[name="item"]');if(!input)return;
        input.value=t.checklist[index].text;
        document.getElementById(`kb-checklist-view-${index}`)?.classList.add('hidden');
        form.classList.remove('hidden');input.focus();
    }

    function cancelChecklistEdit(index) {
        if(state.saving)return;
        document.getElementById(`kb-checklist-edit-${index}`)?.classList.add('hidden');
        document.getElementById(`kb-checklist-view-${index}`)?.classList.remove('hidden');
    }

    async function saveChecklistItem(e,index) {
        e.preventDefault();const t=findTask(state.activeTaskId);
        if(state.saving||!t?.checklist[index]||!canEdit(t))return;
        const text=e.target.querySelector('input[name="item"]')?.value.trim();
        if(!text){notify('กรุณาระบุข้อความ Checklist');return;}
        if(text===t.checklist[index].text){cancelChecklistEdit(index);return;}
        const controls=e.target.querySelectorAll('input,button');
        controls.forEach(el=>el.disabled=true);
        const button=e.target.querySelector('button[type="submit"]');if(button)button.textContent='กำลังบันทึก...';
        try {
            const checklist=t.checklist.map((c,i)=>i===index?{...c,text}:c);
            const saved=await persistTask({...t,checklist});
            if(saved&&state.activeTaskId===t.id){openTask(saved.id);notify('แก้ไข Checklist แล้ว');}
        } finally {
            controls.forEach(el=>el.disabled=false);if(button)button.textContent='บันทึก';
        }
    }

    async function addChecklistItem(e) {
        e.preventDefault();const t=state.tasks.find(t=>t.id===state.activeTaskId);if(!t)return;
        const text=e.target.querySelector('input[name="item"]')?.value.trim();if(!text)return;
        const saved=await persistTask({...t,checklist:[...t.checklist,{id:crypto.randomUUID(),text,done:false}]});if(saved)openTask(saved.id);
    }

    async function addComment(e) {
        e.preventDefault();const t=state.tasks.find(t=>t.id===state.activeTaskId);if(!t)return;
        const text=e.target.querySelector('textarea[name="comment"]')?.value.trim();if(!text)return;
        const saved=await persistTask({...t,comments:[...t.comments,{id:crypto.randomUUID(),text}]});if(saved){openTask(saved.id);notify('เพิ่มความคิดเห็นแล้ว');}
    }

    function updateCreationOwners(branch){const el=document.getElementById('kpi-task-drawer')?.querySelector('select[name="owner"]');if(el)el.innerHTML=getEmployees(branch).map(e=>`<option value="${esc(e.uid)}" ${e.uid===context().userUid?'selected':''}>${esc(e.name)}</option>`).join('');}
    function openNewTaskModal(initialStatus = 'open') {
        const currentUid = String(context().userUid || '').toLowerCase();
        const initialBranch=scope()==='ALL'?'':scope();
        const ownerOptionsHtml = getEmployees(initialBranch||'unselected').map(e => `
            <option value="${esc(e.uid)}" ${String(e.uid).toLowerCase() === currentUid ? 'selected' : ''}>${esc(e.name)}</option>
        `).join('');

        const today = typeof window.getTodayBangkokDateStr === 'function' ? window.getTodayBangkokDateStr() : new Date().toISOString().slice(0, 10);

        const html = `
            <div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
                <span class="text-xs font-bold text-slate-500">สร้างงานใหม่</span>
                <button type="button" onclick="window.KpiKanbanBoard.closeDrawer()" class="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500">
                    <i class="fa-solid fa-xmark text-sm"></i>
                </button>
            </div>
            <h2 class="text-base font-bold text-slate-900 mb-1">เพิ่มงานใหม่ให้ทีม</h2>
            <p class="text-xs text-slate-500 mb-4">ระบุงาน คนรับผิดชอบ และวันที่ต้องการให้เสร็จ</p>

            <form onsubmit="window.KpiKanbanBoard.handleCreateTask(event)" class="space-y-3.5">
                <input type="hidden" name="status" value="${esc(initialStatus)}">
                <label class="block text-xs font-bold text-slate-700">สาขาของงาน<select name="branch" required aria-label="สาขาของงาน" onchange="window.KpiKanbanBoard.updateCreationOwners(this.value)" class="mt-1 w-full p-2 border rounded-xl"><option value="">เลือกสาขา</option>${scopedBranches().map(b=>`<option value="${b}" ${b===initialBranch?'selected':''}>${b}</option>`).join('')}</select></label>
                <div>
                    <label class="block text-[11px] font-bold text-slate-700 mb-1">ชื่องาน <span class="text-red-500">*</span></label>
                    <input type="text" name="title" required placeholder="เช่น จัดพื้นที่สินค้าโซน B" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                </div>
                <div>
                    <label class="block text-[11px] font-bold text-slate-700 mb-1">รายละเอียด</label>
                    <textarea name="detail" placeholder="เป้าหมายหรือรายละเอียดที่ทีมควรรู้..." class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500 min-h-[70px]"></textarea>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">ผู้รับผิดชอบ</label>
                        <select name="owner" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                            ${ownerOptionsHtml}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">กำหนดเสร็จ</label>
                        <input type="date" name="due" required value="${today}" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500"><small class="block text-xs text-slate-600">วันที่แสดงเป็น พ.ศ. · เลือกวันตามปฏิทินของอุปกรณ์</small>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">หมวดงาน</label>
                        <select name="category" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                            <option>คลังสินค้า</option>
                            <option>งานปรับปรุง</option>
                            <option>เอกสาร/ระบบ</option>
                            <option>หน้าร้าน TRD</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">ความสำคัญ</label>
                        <select name="priority" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                            <option value="normal">ปกติ</option>
                            <option value="high">สำคัญสูง</option>
                        </select>
                    </div>
                </div>
                <div>
                    <label class="block text-[11px] font-bold text-slate-700 mb-1">พื้นที่</label>
                    <input type="text" name="area" placeholder="เช่น W1 / แร็ค A3" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                </div>
                <div>
                    <label for="kb-create-next-input" class="block text-[11px] font-bold text-slate-700 mb-1">ขั้นถัดไป / วันติดตาม</label>
                    <input type="text" id="kb-create-next-input" name="next" ${needsNextStep(initialStatus) ? 'required' : ''} aria-describedby="kb-create-next-help" placeholder="เช่น ตรวจรายการสินค้า 3 ต.ค." class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-500">
                    <p id="kb-create-next-help" class="mt-1 text-[11px] text-slate-600">ระบุสิ่งที่จะทำและวันติดตาม · จำเป็นเมื่อเริ่มงาน · กำหนดเสร็จของงานยังอยู่ช่องเดิม</p>
                </div>

                <div id="kb-create-form-error" role="alert" class="hidden text-xs text-red-700 font-bold p-2 bg-red-50 rounded-lg"></div>

                <div class="flex gap-2 pt-2">
                    <button type="button" onclick="window.KpiKanbanBoard.closeDrawer()" class="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs hover:bg-slate-50">
                        ยกเลิก
                    </button>
                    <button type="submit" class="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-sm transition-all">
                        สร้างงาน
                    </button>
                </div>
            </form>
        `;

        showDrawer(html);
    }

    async function handleCreateTask(e) {
        e.preventDefault();
        const form = e.target;
        const formData = new FormData(form);
        const branch=formData.get('branch');if(!scopedBranches().includes(branch)){notify('กรุณาเลือกสาขาของงาน');return;}
        const title = (formData.get('title') || '').trim();
        if (!title) return;

        const id = `KB-${crypto.randomUUID()}`;
        const owner = formData.get('owner');
        if(!getEmployees(branch).some(employee=>employee.uid===owner)){notify('กรุณาเลือกผู้รับผิดชอบในสาขานี้');return;}
        const ownerName = resolveEmployeeName(owner,branch);
        const status = formData.get('status') || 'open';
        const nextStep = (formData.get('next') || '').trim();
        const errEl = document.getElementById('kb-create-form-error');
        if (errEl) errEl.classList.add('hidden');
        if (needsNextStep(status) && !hasNextStep(nextStep)) {
            if (errEl) {
                errEl.textContent = 'กรุณาระบุขั้นถัดไป เช่น สิ่งที่จะทำและวันติดตาม ก่อนสร้างงาน';
                errEl.classList.remove('hidden');
            }
            return;
        }

        const newTask = {
            id,
            actionId: id,
            branch,
            title,
            detail: (formData.get('detail') || '').trim(),
            owner,
            ownerName,
            category: formData.get('category'),
            priority: formData.get('priority'),
            area: (formData.get('area') || 'คลัง '+branch).trim(),
            status,
            due: formData.get('due'),
            next: nextStep,
            blocked: '',
            note: '',
            checklist: [],
            comments: [],
            history: [`สร้างงาน · ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`],
            sourceIssueId: null,
            attachments: []
        };

        const saved=await persistTask({...newTask,revision:0});
        if(saved){closeDrawer();notify(`สร้างงาน ${saved.taskCode} เรียบร้อยแล้ว`+(!matchesMonth(saved)?' · งานอยู่นอกเดือนที่เลือก ดูได้ที่ “ทั้งหมด”':''));}
    }

    function openClaimIssueModal(issueId) {
        if (!state.issueReady) { notify('ยังไม่ได้เชื่อมข้อมูลปัญหาต้นทาง'); return; }
        const issue = state.incomingIssues.find(i => i.id === issueId);
        if (!issue) { notify('ยังไม่ได้เชื่อมข้อมูลปัญหาต้นทาง'); return; }
        if (issue.taskId) {
            const task=state.tasks.find(t=>t.id===issue.taskId);
            showDrawer(`<h2 class="font-bold text-lg mb-4">${esc(issue.title)}</h2><p class="text-sm mb-3">${esc(issue.description)}</p><p class="text-xs mb-3">ผู้แจ้ง: ${esc(issue.reporter)} · ${esc(issue.area)}</p><p class="font-bold mb-3">ผู้รับผิดชอบ: ${esc(task?.ownerName||'ดูในงาน')} · ${esc(STATUSES.find(s=>s.id===task?.status)?.label||'')}</p><button type="button" class="p-3 bg-purple-100 rounded-lg" onclick="window.KpiKanbanBoard.openTask(${jsArg(issue.taskId)})">เปิดงานที่รับแล้ว</button><button type="button" class="p-3 ml-2" onclick="window.KpiKanbanBoard.closeDrawer()">ปิด</button>`);
            return;
        }

        const currentUid = String(context().userUid || '').toLowerCase();
        const ownerOptionsHtml = getEmployees(issue.branch).map(e => `
            <option value="${esc(e.uid)}" ${String(e.uid).toLowerCase() === currentUid ? 'selected' : ''}>${esc(e.name)}</option>
        `).join('');

        const today = typeof window.getTodayBangkokDateStr === 'function' ? window.getTodayBangkokDateStr() : new Date().toISOString().slice(0, 10);

        const html = `
            <div class="flex items-center justify-between pb-3 mb-4 border-b border-purple-200">
                <span class="text-xs font-bold text-purple-700">${esc(issue.id.replace('ISS-DEMO-', 'IS-'))} · เรื่องแจ้งปัญหา</span>
                <button type="button" onclick="window.KpiKanbanBoard.closeDrawer()" class="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500">
                    <i class="fa-solid fa-xmark text-sm"></i>
                </button>
            </div>
            <h2 class="text-base font-bold text-slate-900 mb-2">${esc(issue.title)}</h2>
            <p class="text-xs text-slate-600 leading-relaxed mb-4">${esc(issue.description)}</p>

            <div class="space-y-1 text-xs text-slate-500 mb-4 p-3 bg-purple-50/70 rounded-xl border border-purple-100">
                <div>ผู้แจ้ง: <strong>${esc(issue.reporter)}</strong></div>
                <div>พื้นที่: <strong>${esc(issue.area)}</strong></div>
                <div>ทีมที่เกี่ยวข้อง: <strong>${esc(issue.team)}</strong></div>
            </div>

            <form onsubmit="window.KpiKanbanBoard.handleClaimIssue(event, ${jsArg(issue.id)})" class="space-y-3.5">
                <div>
                    <label class="block text-[11px] font-bold text-slate-700 mb-1">ผู้รับงาน</label>
                    <select name="owner" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-purple-500">
                        ${ownerOptionsHtml}
                    </select>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">กำหนดเสร็จ</label>
                        <input type="date" name="due" required value="${today}" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-purple-500"><small class="block text-xs text-slate-600">วันที่แสดงเป็น พ.ศ. · เลือกวันตามปฏิทินของอุปกรณ์</small>
                    </div>
                    <div>
                        <label class="block text-[11px] font-bold text-slate-700 mb-1">สถานะหลังรับงาน</label>
                        <select name="status" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-purple-500">
                            <option value="open">รอเริ่ม</option>
                            <option value="progress">กำลังทำ</option>
                        </select>
                    </div>
                </div>

                <div class="flex gap-2 pt-2">
                    <button type="button" onclick="window.KpiKanbanBoard.closeDrawer()" class="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs hover:bg-slate-50">
                        ยกเลิก
                    </button>
                    <button type="submit" class="flex-1 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs shadow-sm transition-all">
                        ยืนยันรับงาน
                    </button>
                </div>
            </form>
        `;

        showDrawer(html);
    }

    async function handleClaimIssue(e,issueId) {
        e.preventDefault();if(state.saving)return;
        const issue=state.incomingIssues.find(i=>i.id===issueId);if(!issue||issue.taskId||!state.issueReady)return;
        const data=new FormData(e.target),c=context(); state.saving=true;
        try {
            const res=await window.AkraSupabaseKPI.claimIssueTask(c.token,{branch:issue.branch,issueId:issue.sourceId||issueId,ownerUid:data.get('owner'),dueDate:data.get('due'),initialStatus:data.get('status')==='open'?'Open':'In Progress'});
            if(!res?.task)throw Error('invalid_response');
            state.cacheAt=0;
            await loadKanbanBoard(true);closeDrawer();notify('รับงานแล้ว');
        } catch(err){notify('รับงานไม่สำเร็จ กรุณารีเฟรชข้อมูลก่อนลองอีกครั้ง');await loadKanbanBoard();}
        finally{state.saving=false;}
    }

    // Filter controls
    async function setView(viewMode) {
        syncTaskContext();if(state.saving||!['board','list','mine','archive'].includes(viewMode)||viewMode==='archive'&&!context().can('manageTeamTasks'))return;
        const reload=(state.view==='archive')!==(viewMode==='archive');
        state.view = viewMode;
        document.querySelectorAll('.kb-view-btn').forEach(btn => {
            const active = btn.dataset.view === viewMode;
            btn.setAttribute('aria-selected', String(active));
            btn.classList.toggle('bg-white', active);
            btn.classList.toggle('text-blue-700', active);
            btn.classList.toggle('shadow-sm', active);
            btn.classList.toggle('text-slate-600', !active);
        });
        if(reload){state.tasks=[];state.incomingIssues=[];closeDrawer();await loadKanbanBoard();}else renderBoard();
    }

    function toggleOverdue() {
        state.overdueOnly = !state.overdueOnly;
        const btn = document.getElementById('kb-overdue-toggle');
        if (btn) {
            btn.setAttribute('aria-pressed', String(state.overdueOnly));
            btn.classList.toggle('bg-red-50', state.overdueOnly);
            btn.classList.toggle('border-red-300', state.overdueOnly);
            btn.classList.toggle('text-red-700', state.overdueOnly);
        }
        renderBoard();
    }

    function toggleBlocked() {
        state.blockedOnly = !state.blockedOnly;
        const btn = document.getElementById('kb-blocked-toggle');
        if (btn) {
            btn.setAttribute('aria-pressed', String(state.blockedOnly));
            btn.classList.toggle('bg-amber-50', state.blockedOnly);
            btn.classList.toggle('border-amber-400', state.blockedOnly);
            btn.classList.toggle('text-amber-900', state.blockedOnly);
        }
        renderBoard();
    }

    function initEventListeners() {
        if (state.isInitialized) return;
        state.isInitialized = true;

        const searchInput = document.getElementById('kb-search');
        if (searchInput) {
            searchInput.addEventListener('input', e => {
                state.search = e.target.value;
                renderBoard();
            });
        }

        const ownerSelect = document.getElementById('kb-filter-owner');
        if (ownerSelect) {
            ownerSelect.addEventListener('change', e => {
                state.ownerFilter = e.target.value;
                renderBoard();
            });
        }

        const catSelect = document.getElementById('kb-filter-category');
        if (catSelect) {
            catSelect.addEventListener('change', e => {
                state.categoryFilter = e.target.value;
                renderBoard();
            });
        }
    }

    // Public API
    window.KpiKanbanBoard = {
        loadKanbanBoard,
        invalidate,
        setBranchScope,
        updateCreationOwners,
        renderBoard,
        openTask,
        openFromDashboard,
        uploadImage,
        retryImage,
        removeImage,
        openImage,
        closeImage,
        closeDrawer,
        setTaskArchived,
        openDeleteTask,
        handleDeleteTask,
        reconcileTaskDeletion,
        openNewTaskModal,
        handleCreateTask,
        handleSaveTask,
        handleStatusFieldChange,
        toggleChecklist,
        editChecklistItem,
        cancelChecklistEdit,
        saveChecklistItem,
        addChecklistItem,
        addComment,
        openClaimIssueModal,
        handleClaimIssue,
        setView,
        setMobileLane,
        setMonth,
        setCarryover,
        toggleOverdue,
        toggleBlocked,
        initEventListeners
    };

})(window);
