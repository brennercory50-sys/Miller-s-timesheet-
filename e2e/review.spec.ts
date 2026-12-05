import {test,expect,Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
const dir='review-screenshots';
async function login(page:Page,id:string){
 await page.goto('/');await page.getByLabel('Employee ID').fill(id);await page.getByLabel('4-digit PIN').fill('2468');await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByText('Confirm your week.')).toBeVisible();
}
async function shot(page:Page,name:string){
 for(const width of [390,1280])for(const theme of ['light','dark','sun']){
  await page.setViewportSize({width,height:width===390?844:900});
  await page.getByLabel('Appearance').selectOption(theme);
  await page.screenshot({path:dir+'/'+name+'-'+width+'-'+theme+'.png',fullPage:true,animations:'disabled'});
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1);expect(overflow).toBe(false);
 }
 await page.setViewportSize({width:390,height:844});await page.getByLabel('Appearance').selectOption('light');
}
test('first checkpoint workflow and review screenshots',async({browser})=>{
 await mkdir(dir,{recursive:true});
 const owner=await browser.newContext({viewport:{width:390,height:844}}),op=await owner.newPage();
 const errors:string[]=[];op.on('pageerror',e=>errors.push(e.message));
 await op.goto('/');await shot(op,'login');await login(op,'MS-001');
 await op.getByRole('button',{name:'Crew sheet',exact:true}).click();await expect(op.getByRole('heading',{name:'Submit your crew'})).toBeVisible();await shot(op,'owner-crew');
 const lead=await browser.newContext({viewport:{width:390,height:844}}),lp=await lead.newPage();lp.on('pageerror',e=>errors.push(e.message));
 await login(lp,'MS-007');await lp.getByRole('button',{name:'Crew sheet',exact:true}).click();await expect(lp.getByRole('heading',{name:'Submit your crew'})).toBeVisible();await shot(lp,'lead-crew');
 await lp.getByRole('button',{name:'Fill weekdays full'}).click();await lp.getByRole('button',{name:'Submit crew sheet'}).click();await expect(lp.getByText('Crew sheet saved.')).toBeVisible();
 await op.getByLabel('Employee ID').fill('MS-009');await op.getByRole('button',{name:'Staging confirmation link',exact:true}).click();
 const link=await op.getByRole('link',{name:'Open confirmation link'}).getAttribute('href');expect(link).toBeTruthy();
 const emp=await browser.newContext({viewport:{width:390,height:844}}),ep=await emp.newPage();ep.on('pageerror',e=>errors.push(e.message));
 await ep.goto(link!);await expect(ep.getByRole('heading',{name:'Confirm your week.'})).toBeVisible();await shot(ep,'employee-confirm');
 await ep.getByRole('button',{name:'Confirm my week'}).click();await expect(ep.getByRole('heading',{name:'Sign your timesheet'})).toBeVisible();await shot(ep,'signature');
 const canvas=ep.locator('canvas');const b=await canvas.boundingBox();expect(b).toBeTruthy();
 await ep.mouse.move(b!.x+25,b!.y+25);await ep.mouse.down();await ep.mouse.move(b!.x+100,b!.y+75,{steps:8});await ep.mouse.move(b!.x+180,b!.y+45,{steps:8});await ep.mouse.up();
 await ep.getByRole('button',{name:'Sign & confirm'}).click();await expect(ep.getByRole('heading',{name:'You’re all set.'})).toBeVisible();await shot(ep,'success');
 await ep.getByRole('button',{name:'Back to my week'}).click();
 await ep.getByLabel('Language').selectOption('es');await expect(ep.getByRole('heading',{name:'Confirma tu semana.'})).toBeVisible();await shot(ep,'spanish');
 const office=await browser.newContext({viewport:{width:390,height:844}}),fp=await office.newPage();fp.on('pageerror',e=>errors.push(e.message));await login(fp,'MS-003');await fp.getByRole('button',{name:'Crew sheet',exact:true}).click();await shot(fp,'office-crew');
 const pto=await browser.newContext({viewport:{width:390,height:844}}),pp=await pto.newPage();pp.on('pageerror',e=>errors.push(e.message));await login(pp,'MS-018');await pp.getByRole('group',{name:'Wednesday'}).getByRole('button',{name:'Off'}).click();await pp.getByLabel('Use my paid time off').first().check();await shot(pp,'pto');
 expect(errors).toEqual([]);await Promise.all([owner.close(),lead.close(),emp.close(),office.close(),pto.close()]);
});
