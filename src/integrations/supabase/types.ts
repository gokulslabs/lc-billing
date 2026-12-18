export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type AttendanceRow = {
  employee_id: string;
  work_date: string;
  status: string;
  check_in: string | null;
  check_out: string | null;
  note: string;
  updated_by: string;
  updated_at: string;
};

export type LegacyPurchaseReceiptRow = {
  legacy_id: number;
  purchased_on: string;
  product_code: string;
  group_name: string;
  product_name: string;
  quantity: number;
  unit: "NO" | "MT";
  first_inventory_no: string;
  last_inventory_no: string;
};

type CampaignRow = {
  id: string;
  title: string;
  message: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18";
  };
  public: {
    Tables: {
      legacy_purchase_receipts: {
        Row: LegacyPurchaseReceiptRow;
        Insert: LegacyPurchaseReceiptRow;
        Update: Partial<LegacyPurchaseReceiptRow>;
        Relationships: [];
      };
      staff_attendance: {
        Row: AttendanceRow;
        Insert: Omit<AttendanceRow, "updated_at"> & { updated_at?: string };
        Update: Partial<AttendanceRow>;
        Relationships: [];
      };
      whatsapp_campaigns: {
        Row: CampaignRow;
        Insert: Pick<CampaignRow, "title" | "message" | "created_by">;
        Update: Partial<CampaignRow>;
        Relationships: [];
      };
      expense_records: {
        Row: {
          category: string | null;
          payee: string | null;
          noncash_method: string | null;
          id: string;
          sheet: string;
          entry_date: string;
          sort_order: number;
          details: Json;
          created_at: string;
        };
        Insert: {
          category?: string | null;
          payee?: string | null;
          noncash_method?: string | null;
          id?: string;
          sheet: string;
          entry_date: string;
          sort_order?: number;
          details?: Json;
          created_at?: string;
        };
        Update: {
          category?: string | null;
          payee?: string | null;
          noncash_method?: string | null;
          id?: string;
          sheet?: string;
          entry_date?: string;
          sort_order?: number;
          details?: Json;
          created_at?: string;
        };
        Relationships: [];
      };
      stock_count_rounds: {
        Row: { started_at: string; started_by: string; previous_scans: Json };
        Insert: { started_at: string; started_by: string; previous_scans: Json };
        Update: { started_at?: string; started_by?: string; previous_scans?: Json };
        Relationships: [];
      };
      product_groups: {
        Row: {
          code: string;
          created_at: string;
          discount_percent: number;
          id: string;
          name: string;
          parent_id: string | null;
        };
        Insert: {
          code: string;
          created_at?: string;
          discount_percent?: number;
          id?: string;
          name: string;
          parent_id?: string | null;
        };
        Update: {
          code?: string;
          created_at?: string;
          discount_percent?: number;
          id?: string;
          name?: string;
          parent_id?: string | null;
        };
        Relationships: [];
      };
      products: {
        Row: {
          code: string;
          created_at: string;
          group_id: string;
          id: string;
          name: string;
          price: number;
          size_label: string | null;
          unit: string;
        };
        Insert: {
          code: string | null;
          created_at?: string;
          group_id: string;
          id?: string;
          name: string;
          price: number;
          size_label?: string | null;
          unit: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          group_id?: string;
          id?: string;
          name?: string;
          price?: number;
          size_label?: string | null;
          unit?: string;
        };
        Relationships: [];
      };
      customers: {
        Row: {
          address: string | null;
          book_no: string | null;
          created_at: string;
          id: string;
          is_walk_in: boolean;
          name: string;
          phone: string | null;
        };
        Insert: {
          address?: string | null;
          book_no?: string | null;
          created_at?: string;
          id?: string;
          is_walk_in?: boolean;
          name: string;
          phone?: string | null;
        };
        Update: {
          address?: string | null;
          book_no?: string | null;
          created_at?: string;
          id?: string;
          is_walk_in?: boolean;
          name?: string;
          phone?: string | null;
        };
        Relationships: [];
      };
      customer_measurement_profiles: {
        Row: {
          id: string;
          customer_id: string;
          product_id: string;
          person_name: string;
          measurements: Json;
          updated_at: string;
        };
        Insert: {
          id?: string;
          customer_id: string;
          product_id: string;
          person_name: string;
          measurements: Json;
          updated_at?: string;
        };
        Update: {
          product_id?: string;
          person_name?: string;
          measurements?: Json;
          updated_at?: string;
        };
        Relationships: [];
      };
      inventory_items: {
        Row: {
          stock_verified_at: string | null;
          stock_verified_quantity: number | null;
          created_at: string;
          id: string;
          inventory_no: string;
          product_id: string;
          quantity: number;
          received_quantity: number;
          status: string;
          supplier_name: string | null;
          supplier_bill_no: string | null;
          cost: number | null;
        };
        Insert: {
          stock_verified_at?: string | null;
          stock_verified_quantity?: number | null;
          created_at?: string;
          id?: string;
          inventory_no: string;
          product_id: string;
          quantity: number;
          received_quantity?: number;
          status?: string;
          supplier_name?: string | null;
          supplier_bill_no?: string | null;
          cost?: number | null;
        };
        Update: {
          stock_verified_at?: string | null;
          stock_verified_quantity?: number | null;
          created_at?: string;
          id?: string;
          inventory_no?: string;
          product_id?: string;
          quantity?: number;
          received_quantity?: number;
          status?: string;
          supplier_name?: string | null;
          supplier_bill_no?: string | null;
          cost?: number | null;
        };
        Relationships: [];
      };
      invoice_lines: {
        Row: {
          amount: number;
          id: string;
          inventory_item_id: string | null;
          inventory_no: string;
          invoice_id: string;
          stitching_order_id: string | null;
          product_code: string | null;
          product_id: string;
          product_name: string | null;
          group_name: string | null;
          quantity: number;
          rate: number;
        };
        Insert: {
          amount: number;
          id?: string;
          inventory_item_id?: string | null;
          inventory_no: string;
          invoice_id: string;
          product_code?: string | null;
          product_id: string;
          stitching_order_id?: string | null;
          product_name?: string | null;
          group_name?: string | null;
          quantity: number;
          rate: number;
        };
        Update: {
          amount?: number;
          id?: string;
          inventory_item_id?: string | null;
          inventory_no?: string;
          invoice_id?: string;
          product_code?: string | null;
          product_id?: string;
          product_name?: string | null;
          group_name?: string | null;
          quantity?: number;
          rate?: number;
        };
        Relationships: [];
      };
      invoice_item_returns: {
        Row: {
          id: string;
          returned_at: string;
          returned_on: string;
          invoice_id: string;
          bill_no: string;
          customer_name: string;
          inventory_no: string;
          product_code: string;
          product_name: string;
          unit: string;
          returned_quantity: number;
          line_value_removed: number;
        };
        Insert: {
          id?: string;
          returned_at?: string;
          returned_on?: string;
          invoice_id: string;
          bill_no: string;
          customer_name: string;
          inventory_no: string;
          product_code: string;
          product_name: string;
          unit: string;
          returned_quantity: number;
          line_value_removed: number;
        };
        Update: {
          id?: string;
          returned_at?: string;
          returned_on?: string;
          invoice_id?: string;
          bill_no?: string;
          customer_name?: string;
          inventory_no?: string;
          product_code?: string;
          product_name?: string;
          unit?: string;
          returned_quantity?: number;
          line_value_removed?: number;
        };
        Relationships: [];
      };
      invoices: {
        Row: {
          bill_no: string;
          billed_on: string;
          created_at: string;
          customer_id: string;
          id: string;
          remarks: string | null;
          status: string;
        };
        Insert: {
          bill_no?: string;
          billed_on?: string;
          created_at?: string;
          customer_id: string;
          id?: string;
          remarks?: string | null;
          status?: string;
        };
        Update: {
          bill_no?: string;
          billed_on?: string;
          created_at?: string;
          customer_id?: string;
          id?: string;
          remarks?: string | null;
          status?: string;
        };
        Relationships: [];
      };
      payments: {
        Row: {
          amount: number;
          created_at: string;
          id: string;
          invoice_id: string;
          paid_on: string;
          showroom: string | null;
          mode: string | null;
        };
        Insert: {
          amount: number;
          created_at?: string;
          id?: string;
          invoice_id: string;
          paid_on?: string;
          showroom?: string | null;
          mode?: string | null;
        };
        Update: {
          amount?: number;
          created_at?: string;
          id?: string;
          invoice_id?: string;
          paid_on?: string;
          showroom?: string | null;
          mode?: string | null;
        };
        Relationships: [];
      };
      stitching_measurement_fields: {
        Row: {
          id: string;
          label: string;
          sort_order: number;
          stitching_product_id: string;
        };
        Insert: {
          id?: string;
          label: string;
          sort_order?: number;
          stitching_product_id: string;
        };
        Update: {
          id?: string;
          label?: string;
          sort_order?: number;
          stitching_product_id?: string;
        };
        Relationships: [];
      };
      stitching_order_measurements: {
        Row: {
          id: string;
          label: string;
          order_id: string;
          sort_order: number;
          value: string;
        };
        Insert: {
          id?: string;
          label: string;
          order_id: string;
          sort_order?: number;
          value: string;
        };
        Update: {
          id?: string;
          label?: string;
          order_id?: string;
          sort_order?: number;
          value?: string;
        };
        Relationships: [];
      };
      stitching_orders: {
        Row: {
          customer_record: boolean;
          wearer: string | null;
          garment_category: string | null;
          design_details: string | null;
          garment_size: string | null;
          tailoring_notes: string | null;
          other_measurements: string | null;
          description: string | null;
          processes: string[];
          amount: number;
          checkout_billable: boolean;
          tailor_id: string | null;
          bag_no: string | null;
          created_at: string;
          customer_id: string;
          delivery_on: string | null;
          id: string;
          order_no: string;
          ordered_on: string;
          status: string;
          stitching_product_id: string | null;
        };
        Insert: {
          customer_record?: boolean;
          wearer?: string | null;
          garment_category?: string | null;
          design_details?: string | null;
          garment_size?: string | null;
          tailoring_notes?: string | null;
          other_measurements?: string | null;
          description?: string | null;
          processes?: string[];
          amount?: number;
          bag_no?: string | null;
          created_at?: string;
          customer_id: string;
          delivery_on?: string | null;
          id?: string;
          order_no?: string;
          ordered_on?: string;
          status?: string;
          stitching_product_id?: string | null;
        };
        Update: {
          customer_record?: boolean;
          wearer?: string | null;
          garment_category?: string | null;
          design_details?: string | null;
          garment_size?: string | null;
          tailoring_notes?: string | null;
          other_measurements?: string | null;
          description?: string | null;
          processes?: string[];
          amount?: number;
          bag_no?: string | null;
          created_at?: string;
          customer_id?: string;
          delivery_on?: string | null;
          id?: string;
          order_no?: string;
          ordered_on?: string;
          status?: string;
          stitching_product_id?: string | null;
        };
        Relationships: [];
      };
      stitching_processes: {
        Row: {
          id: string;
          name: string;
          sort_order: number;
        };
        Insert: {
          id?: string;
          name: string;
          sort_order?: number;
        };
        Update: {
          id?: string;
          name?: string;
          sort_order?: number;
        };
        Relationships: [];
      };
      stitching_products: {
        Row: {
          id: string;
          name: string;
          sort_order: number;
        };
        Insert: {
          id?: string;
          name: string;
          sort_order?: number;
        };
        Update: {
          id?: string;
          name?: string;
          sort_order?: number;
        };
        Relationships: [];
      };
      profiles: {
        Row: {
          created_at: string;
          full_name: string | null;
          id: string;
        };
        Insert: {
          created_at?: string;
          full_name?: string | null;
          id: string;
        };
        Update: {
          created_at?: string;
          full_name?: string | null;
          id?: string;
        };
        Relationships: [];
      };
      employees: {
        Row: {
          address: string | null;
          archived_at: string | null;
          created_at: string;
          department: string;
          email: string;
          full_name: string;
          gender: string | null;
          id: string;
          mobile: string | null;
        };
        Insert: {
          address?: string | null;
          created_at?: string;
          department: string;
          email: string;
          full_name: string;
          gender?: string | null;
          id: string;
          mobile?: string | null;
        };
        Update: {
          address?: string | null;
          created_at?: string;
          department?: string;
          email?: string;
          full_name?: string;
          gender?: string | null;
          id?: string;
          mobile?: string | null;
        };
        Relationships: [];
      };
      user_roles: {
        Row: {
          id: string;
          login_enabled: boolean;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        Insert: {
          id?: string;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        Update: {
          id?: string;
          role?: Database["public"]["Enums"]["app_role"];
          user_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      stock_verification_report: {
        Row: {
          id: string;
          inventory_no: string;
          product_id: string;
          quantity: number;
          status: string;
          stock_verified_at: string | null;
          stock_verified_quantity: number | null;
          product_code: string;
          product_name: string;
          unit: string;
          price: number;
          group_name: string;
        };
        Relationships: [];
      };
    };
    Functions: {
      shop_inventory_mismatches: {
        Args: Record<PropertyKey, never>;
        Returns: {
          inventoryNo: string;
          productCode: string;
          productName: string;
          received: number;
          billed: number;
          onHand: number;
          difference: number;
        }[];
      };
      shop_bills_by_date: {
        Args: {
          p_from: string | null;
          p_to: string | null;
          p_ascending: boolean;
          p_offset: number;
          p_limit: number;
        };
        Returns: {
          rows: Pick<
            Database["public"]["Tables"]["invoices"]["Row"],
            "id" | "bill_no" | "customer_id" | "billed_on" | "status" | "remarks"
          >[];
          total: number;
        };
      };
      shop_customer_duplicate: {
        Args: { p_name: string; p_book: string; p_phone: string; p_except: string | null };
        Returns: "phone" | "card" | null;
      };
      shop_bill_breakdown: {
        Args: { p_ids: string[] };
        Returns: {
          invoice_id: string;
          gross: number;
          net: number;
          collected: number;
          return_credit: number;
        }[];
      };
      shop_bill_amounts: {
        Args: { p_ids: string[] };
        Returns: { invoice_id: string; gross: number; net: number; collected: number }[];
      };
      shop_day_close: {
        Args: { p_day: string; p_modes: string[] };
        Returns: {
          date: string;
          bills: number;
          billed: number;
          collected: number;
          due: number;
          returnCredit: number;
          refundDue: number;
          pending: number;
          unpaid: number;
          modes: { mode: string; amount: number }[];
        };
      };
      shop_set_invoice_discount: {
        Args: { p_invoice_id: string; p_discount: number };
        Returns:
          "ok" | "not_found" | "cancelled" | "no_lines" | "invalid_discount" | "below_collected";
      };
      shop_edit_invoice_line_price: {
        Args: {
          p_key: string;
          p_hash: string;
          p_actor: string;
          p_invoice_id: string;
          p_line_id: string;
          p_expected_quantity: number;
          p_expected_rate: number;
          p_expected_amount: number;
          p_rate: number;
          p_discount: number;
        };
        Returns: string;
      };
      shop_remove_invoice_payment: {
        Args: { p_invoice_id: string; p_payment_id: string; p_today: string; p_reason: string };
        Returns: "ok" | "not_found" | "cancelled" | "payment_not_found" | "older_payment";
      };
      shop_add_invoice_line: {
        Args: {
          p_invoice_id: string;
          p_customer_id: string;
          p_stock_id: string;
          p_product_id: string;
          p_inventory_no: string;
          p_expected_stock: number;
          p_quantity: number;
          p_rate: number;
          p_amount: number;
          p_is_piece: boolean;
        };
        Returns: string;
      };
      shop_update_customer_record_measurements: { Args: { p_id: string; p_measurements: Json }; Returns: boolean };
      shop_stitching_billing: { Args: { p_order_id: string }; Returns: Json };
      shop_billable_stitching: {
        Args: { p_customer_id: string; p_query: string };
        Returns: { id: string; orderNo: string; garment: string; amount: number }[];
      };
      shop_save_stitching_assignment: {
        Args: { p_id: string | null; p_order: Json; p_measurements: Json };
        Returns: string;
      };
      shop_checkout_invoice: {
        Args: { p_key: string; p_hash: string; p_actor: string; p_day: string; p_checkout: Json };
        Returns: string;
      };
      shop_replace_invoice_item: {
        Args: {
          p_key: string;
          p_hash: string;
          p_actor: string;
          p_invoice_id: string;
          p_customer_id: string;
          p_line_id: string;
          p_expected_quantity: number;
          p_expected_amount: number;
          p_replacement: Json;
        };
        Returns: string;
      };
      shop_add_invoice_tailoring_job: {
        Args: {
          p_key: string;
          p_hash: string;
          p_actor: string;
          p_invoice_id: string;
          p_customer_id: string;
          p_day: string;
          p_order: Json;
          p_measurements: Json;
        };
        Returns: string;
      };
      shop_checkout_invoice_with_tailoring: {
        Args: { p_key: string; p_hash: string; p_actor: string; p_day: string; p_checkout: Json };
        Returns: string;
      };
      shop_add_invoice_line_once: {
        Args: {
          p_key: string;
          p_hash: string;
          p_actor: string;
          p_invoice_id: string;
          p_customer_id: string;
          p_stock_id: string;
          p_product_id: string;
          p_inventory_no: string;
          p_expected_stock: number;
          p_quantity: number;
          p_rate: number;
          p_amount: number;
          p_is_piece: boolean;
        };
        Returns: string;
      };
      shop_collect_invoice_once: {
        Args: {
          p_key: string;
          p_hash: string;
          p_actor: string;
          p_invoice_id: string;
          p_amount: number;
          p_paid_on: string;
          p_mode: string;
          p_showroom: string | null;
        };
        Returns: string;
      };
      shop_return_invoice_line_once: {
        Args: {
          p_key: string;
          p_hash: string;
          p_actor: string;
          p_invoice_id: string;
          p_line_id: string;
          p_expected_quantity: number;
          p_expected_amount: number;
          p_new_quantity: number;
          p_new_amount: number;
        };
        Returns: string;
      };
      shop_return_invoice_line: {
        Args: {
          p_invoice_id: string;
          p_line_id: string;
          p_expected_quantity: number;
          p_expected_amount: number;
          p_new_quantity: number;
          p_new_amount: number;
        };
        Returns: undefined;
      };
      shop_adjust_stock: {
        Args: {
          p_id: string;
          p_expected: number;
          p_quantity: number | null;
          p_status: string | null;
          p_actor: string;
        };
        Returns: Database["public"]["Tables"]["inventory_items"]["Row"][];
      };
      shop_receive_stock_once: {
        Args: {
          p_key: string;
          p_actor: string;
          p_product_id: string;
          p_number: string | null;
          p_count: number;
          p_quantity: number;
          p_cost: number | null;
          p_supplier: string | null;
          p_bill: string | null;
        };
        Returns: Database["public"]["Tables"]["inventory_items"]["Row"][];
      };
      shop_add_stock: {
        Args: {
          p_product_id: string;
          p_count: number;
          p_quantity: number;
          p_cost: number | null;
          p_supplier_name: string | null;
          p_supplier_bill_no: string | null;
        };
        Returns: {
          id: string;
          inventory_no: string;
          product_id: string;
          quantity: number;
          status: string;
        }[];
      };
      shop_save_stitching_order: {
        Args: { p_id: string | null; p_order: Json; p_measurements: Json };
        Returns: string | null;
      };
      shop_cancel_invoice: {
        Args: { p_invoice_id: string; p_remarks: string };
        Returns: "ok" | "not_found" | "cancelled" | "has_payment";
      };
      shop_collect_invoice: {
        Args: {
          p_invoice_id: string;
          p_amount: number;
          p_paid_on: string;
          p_mode: string;
          p_showroom: string | null;
        };
        Returns: "ok" | "not_found" | "cancelled" | "invalid_amount" | "exceeds_balance";
      };
      shop_dashboard_summary: {
        Args: { p_day: string; p_new_counter_from: string };
        Returns: import("@/lib/dashboard").DashboardStats;
      };
      shop_business_analytics: {
        Args: { p_from: string; p_to: string };
        Returns: Json;
      };
      shop_advanced_analytics: {
        Args: {
          p_from: string;
          p_to: string;
          p_section?: string;
          p_page?: number;
          p_page_size?: number;
          p_search?: string;
        };
        Returns: Json;
      };
      shop_stock_by_product: {
        Args: { p_search: string; p_category_id: string | null; p_stock: string; p_page: number };
        Returns: Json;
      };
      shop_dashboard_low_stock: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      shop_product_group_stock_summary: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      shop_preview_inventory_item: {
        Args: { p_inventory_no: string };
        Returns: Json;
      };
      shop_invoice_report_details: {
        Args: { p_from: string; p_to: string };
        Returns: {
          billNo: string;
          billedOn: string;
          customerName: string;
          customerPhone: string | null;
          lineCount: number;
          gross: number;
          discount: number;
          net: number;
          paymentModes: string[];
          recordedReturns: number;
        }[];
      };
      shop_invoice_report: {
        Args: { p_from: string; p_to: string; p_cancelled: boolean };
        Returns: (import("@/lib/reports").InvoiceReportRow & { remarks: string | null })[];
      };
      shop_pending_report: {
        Args: {
          p_new_counter_from: string;
          p_old: boolean;
          p_offset: number;
          p_limit: number | null;
        };
        Returns: {
          pending: (import("@/lib/reports").PendingRow & {
            billedOn: string;
            customerName: string;
            status: "open" | "partial";
          })[];
          total: number;
          totals: { invoiced: number; paid: number; balance: number };
        };
      };
      shop_due_report: {
        Args: {
          p_new_counter_from: string;
          p_old: boolean;
          p_offset: number;
          p_limit: number | null;
        };
        Returns: Json;
      };
      shop_inventory_summary: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      shop_customer_totals: {
        Args: { p_customer_id: string };
        Returns: { billed: number; collected: number }[];
      };
      shop_stitching_board: {
        Args: { p_today: string };
        Returns: Json;
      };
      customer_signup_enabled: { Args: Record<PropertyKey, never>; Returns: boolean };
      start_stock_count: {
        Args: { actor: string; expected_start: string | null };
        Returns: string;
      };
      save_group_discounts: { Args: { changes: Json }; Returns: undefined };
      shop_sales_expense_activity: {
        Args: { p_from: string; p_to: string; p_monthly: boolean };
        Returns: { period: string; sales: number; refunds: number }[];
      };
      shop_item_sales_report: {
        Args: { p_from: string; p_to: string; p_page: number; p_page_size: number };
        Returns: Json;
      };
      shop_delete_expense_only: { Args: { p_id: string }; Returns: boolean };
      shop_tailoring_analytics: {
        Args: {
          p_from: string;
          p_to: string;
          p_today: string;
          p_page: number;
          p_page_size: number;
          p_search: string;
        };
        Returns: Json;
      };
      shop_save_tailoring_order: {
        Args: { p_id: string | null; p_order: Json; p_measurements: Json };
        Returns: string;
      };
      shop_update_team_access: {
        Args: {
          actor: string;
          member: string;
          next_role: "admin" | "staff" | "master" | null;
          access_action: string | null;
        };
        Returns: undefined;
      };
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"];
          _user_id: string;
        };
        Returns: boolean;
      };
    };
    Enums: {
      app_role: "admin" | "staff" | "master";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "staff", "master"],
    },
  },
} as const;
