export type Role = 'Employee' | 'Crew Lead' | 'Office' | 'Owner';
export type State = 'Draft' | 'Submitted' | 'Confirmed' | 'Disputed' | 'Ready' | 'Needs Review' | 'Approved' | 'Locked' | 'Reopened';
export type Day = { date: string; workUnits: number; ptoUnits: number; minutes?: number | null };
const zone = 'America/New_York';
export function localStamp(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const p = (k: string) => parts.find(x=>x.type===k)?.value ?? '';
  return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}:${p('second')}`;
}
export function validDate(s:string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s+'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10)===s;
}
export function shift(date:string,days:number):string {
  if(!validDate(date)||!Number.isInteger(days))throw new Error('Invalid calendar date or offset');
  const d=new Date(date+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);
}
export function monday(date:string):string {
  if(!validDate(date))throw new Error('Invalid date');
  return shift(date,-((new Date(date+'T00:00:00Z').getUTCDay()+6)%7));
}
export function completedWeek(now:Date):string {return shift(monday(localStamp(now).slice(0,10)),-7);}
export function late(week:string,now:Date,due='23:59'):boolean {
  if(monday(week)!==week||!/^([01]\d|2[0-3]):[0-5]\d$/.test(due))throw new Error('Invalid deadline');
  return localStamp(now)>shift(week,8)+'T'+due+':59';
}
export function validateDays(week:string,days:Day[],trackHours:boolean):void {
  if(monday(week)!==week||days.length!==7)throw new Error('Expected a Monday and seven days');
  for(let i=0;i<7;i++){
    const d=days[i];
    if(d.date!==shift(week,i)||![0,1,2].includes(d.workUnits)||![0,1,2].includes(d.ptoUnits)||d.workUnits+d.ptoUnits>2)throw new Error('Invalid day or PTO');
    if(d.minutes!=null&&(!trackHours||!Number.isInteger(d.minutes)||d.minutes<0||d.minutes>1440||(d.workUnits===0&&d.minutes!==0)))throw new Error('Invalid hours');
  }
}
export function sumUnits(days:Day[]):{worked:number;requestedPto:number;minutes:number}{return days.reduce((a,d)=>({worked:a.worked+d.workUnits,requestedPto:a.requestedPto+d.ptoUnits,minutes:a.minutes+(d.minutes??0)}),{worked:0,requestedPto:0,minutes:0});}
export function classify(days:Day[],isLate:boolean,corrected:boolean,disputed:boolean):'Ready'|'Needs Review'{return isLate||corrected||disputed||days.some((d,i)=>d.workUnits===1||d.ptoUnits>0||(i>=5&&d.workUnits>0))?'Needs Review':'Ready';}
export function canRead(role:Role,actor:string,target:string,assigned:boolean):boolean{return actor===target||role==='Owner'||role==='Office'||(role==='Crew Lead'&&assigned);}
export function canLeadWrite(role:Role,assigned:boolean):boolean{return role==='Office'||role==='Owner'||(role==='Crew Lead'&&assigned);}
export function availablePto(balance:number,reserved:number,requested:number):boolean{return [balance,reserved,requested].every(n=>Number.isSafeInteger(n)&&n>=0)&&reserved+requested<=balance;}
const transitions:Record<State,State[]>={Draft:['Submitted'],Submitted:['Confirmed','Disputed'],Confirmed:['Ready','Needs Review'],Disputed:['Needs Review'],Ready:['Approved','Needs Review'], 'Needs Review':['Submitted','Approved'],Approved:['Locked','Needs Review'],Locked:['Reopened'],Reopened:['Locked','Needs Review']};
export function assertTransition(from:State,to:State,role:Role):void{
  if(!transitions[from].includes(to))throw new Error('Invalid transition');
  if(['Approved','Locked','Reopened'].includes(to)&&role!=='Owner')throw new Error('Owner permission required');
}
