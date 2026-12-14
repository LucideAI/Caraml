type expr =
  | Num of int
  | Add of expr * expr
  | Mul of expr * expr
  | Neg of expr
let rec eval = function
  | Num n -> n
  | Add (a, b) -> eval a + eval b
  | Mul (a, b) -> eval a * eval b
  | Neg e -> - (eval e)
let rec show = function
  | Num n -> string_of_int n
  | Add (a, b) -> "(" ^ show a ^ " + " ^ show b ^ ")"
  | Mul (a, b) -> show a ^ " * " ^ show b
  | Neg e -> "-" ^ show e
let e = Add (Num 1, Mul (Num 2, Neg (Num 3)))
let () = print_endline (show e)
let () = print_int (eval e); print_newline ()
