"""Calculation safeguards; all monetary examples are synthetic."""
import importlib.util
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]

class CalculationTests(unittest.TestCase):
 def setUp(self):
  path=ROOT/'execution_calculation.py'
  self.assertTrue(path.exists(),'同步计算表模块尚未实现')
  spec=importlib.util.spec_from_file_location('calculation_test',path)
  self.m=importlib.util.module_from_spec(spec);spec.loader.exec_module(self.m)
  self.e={'case_number':'（2025）演民初1号','principal':'10000','awarded_costs':[{'label':'担保费','amount':'100'}], 'ordinary_interest':{'base':'10000','annual_rate':'3.45','start_date':'2025-01-01'},'needs_review':False}
 def test_unknown_dates_and_payments_are_not_zero(self):
  p=self.m.calculation_payload(self.e,{'calculation':{'annual_day_basis':360,'basis_source':'用户确认'}})
  self.assertIsNone(p['remaining_principal']);self.assertIsNone(p['remaining_costs']);self.assertIsNone(p['as_of_date']);self.assertIsNone(p['delay_start']);self.assertIsNone(p['delay_base']);self.assertEqual(p['annual_day_basis'],360)
 def test_confirmed_nonpayment_allows_award_balances(self):
  p=self.m.calculation_payload(self.e,{'performance':{'status':'none','source':'律师核实'}})
  self.assertEqual(p['remaining_principal'],10000);self.assertEqual(p['remaining_costs'],100);self.assertEqual(p['performance_status'],'期间未还款')
 def test_fixed_interest_needs_source_and_nonpayment_confirmation(self):
  self.e['fixed_interest']={'amount':'20','source':'判项原文核对'}
  self.assertIsNone(self.m.calculation_payload(self.e,{})['remaining_fixed_interest'])
  self.assertEqual(self.m.calculation_payload(self.e,{'performance':{'status':'none','source':'律师确认'}})['remaining_fixed_interest'],20)
  self.e['fixed_interest'].pop('source')
  self.assertIsNone(self.m.calculation_payload(self.e,{'performance':{'status':'none','source':'律师确认'}})['remaining_fixed_interest'])
 def test_partial_payment_never_uses_current_balance_for_historical_interest(self):
  p=self.m.calculation_payload(self.e,{'performance':{'status':'partial','source':'律师核实','remaining_principal':'6000','remaining_costs':'100'}})
  self.assertEqual(p['remaining_principal'],6000);self.assertEqual(p['ordinary_base'],10000);self.assertEqual(p['performance_status'],'需分段核算')
 def test_unsourced_basis_and_delay_dates_stay_unknown(self):
  p=self.m.calculation_payload(self.e,{'effective_date':'2025-01-15','calculation':{'annual_day_basis':360,'delay_start':'2025-01-25','delay_base':10100}})
  self.assertIsNone(p['annual_day_basis']);self.assertIsNone(p['delay_start']);self.assertIsNone(p['delay_base'])
 def test_invalid_numbers_and_dates_rejected(self):
  for c in [{'annual_day_basis':0,'basis_source':'用户确认'},{'as_of_date':'2025-02-30'},{'delay_base':-1,'delay_source':'律师确认'}]:
   with self.subTest(c=c),self.assertRaises(ValueError):self.m.calculation_payload(self.e,{'calculation':c})
 def test_ambiguous_judgment_does_not_populate_calculation_base(self):
  self.e['needs_review']=True
  p=self.m.calculation_payload(self.e,{'performance':{'status':'none','source':'律师核实'}})
  self.assertIsNone(p['ordinary_base']);self.assertIsNone(p['remaining_principal']);self.assertEqual(p['performance_status'],'判项待逐项核对')

if __name__=='__main__':unittest.main()
