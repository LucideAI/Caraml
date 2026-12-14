let rec sum = function [] -> 0 | x :: rest -> x + sum rest
let rec length l = match l with [] -> 0 | _ :: t -> 1 + length t
let rec last = function
  | [] -> failwith "empty"
  | [x] -> x
  | _ :: t -> last t
let rec take n l = match n, l with
  | 0, _ | _, [] -> []
  | n, x :: t -> x :: take (n - 1) t
let rec insert x = function
  | [] -> [x]
  | y :: t as l -> if x <= y then x :: l else y :: insert x t
let rec isort = function [] -> [] | x :: t -> insert x (isort t)
let print_list l = print_endline (String.concat ";" (List.map string_of_int l))
let () = print_int (sum [1; 2; 3]); print_newline ()
let () = print_int (length [7; 8; 9; 10]); print_newline ()
let () = print_int (last [1; 2; 3]); print_newline ()
let () = print_list (take 2 [1; 2; 3; 4])
let () = print_list (isort [3; 1; 2; 5; 4])
