import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {migrateOwner} from '../migrate-owner.mjs';

const invite=randomBytes(32).toString('base64url');
const ownerInviteHash=createHash('sha256').update(invite).digest('hex');
const input={invite:'https://our-wall.github.io/album/#invite='+invite,ownerInviteHash,oldSite:'https://old.example',
  newSite:'https://new.example',email:'owner@example.test',password:'迁移测试所用的密码'};
const session=role=>({token:randomBytes(32).toString('base64url'),role,expiresAt:Date.now()+60000});

function mock(steps) {
  const requests=[];
  const fetch=async (input,options)=>{
    const url=new URL(input), body=JSON.parse(options.body);
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Origin,url.origin);
    const [site,path,status,role]=steps[requests.length];
    assert.equal(url.pathname,'/api/pages/'+path);
    assert.equal(url.host,site+'.example');
    if (path==='logout') assert.match(options.headers.Authorization,/^Bearer [\w-]{43}$/u);
    else {
      assert.equal(body.email,'owner@example.test');
      assert.equal(body.password,'迁移测试所用的密码');
      if (path==='register') assert.equal(body.invite,invite);
    }
    requests.push(path);
    return Response.json(role?session(role):{},{status});
  };
  return {fetch,requests};
}

test('owner migration verifies original credentials and closes old session before writing to new site',async()=>{
  const steps=[['old','login',200,'owner'],['old','logout',200],['new','register',200,'owner'],
    ['new','logout',200],['new','login',200,'owner'],['new','logout',200]];
  const {fetch,requests}=mock(steps);
  await migrateOwner(input,fetch);
  assert.equal(requests.length,steps.length);
});

test('wrong seat invite, rejected old credentials and a guest never cause a new signup',async()=>{
  await assert.rejects(migrateOwner({...input,ownerInviteHash:'0'.repeat(64)},async()=>assert.fail('unexpected request')),/摘要不符/);
  await assert.rejects(migrateOwner({...input,newSite:input.oldSite},async()=>assert.fail('unexpected request')),/不同的网站/);
  await assert.rejects(migrateOwner(input,mock([['old','login',401]]).fetch),/401/);
  const guest=mock([['old','login',200,'guest'],['old','logout',200]]);
  await assert.rejects(migrateOwner(input,guest.fetch),/站主权限/);
  assert.deepEqual(guest.requests,['login','logout']);
});

test('partially completed run verifies the same account and role after a used invite',async()=>{
  const steps=[['old','login',200,'owner'],['old','logout',200],['new','register',409],['new','login',200,'owner'],['new','logout',200]];
  const {fetch,requests}=mock(steps);
  await migrateOwner(input,fetch);
  assert.equal(requests.length,steps.length);
  await assert.rejects(migrateOwner(input,mock([...steps.slice(0,3),['new','login',401]]).fetch),/401/);
});
